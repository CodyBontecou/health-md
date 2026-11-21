package com.healthmd.data.storage

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.healthmd.core.HealthMdCoreSemanticSession
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.data.settings.SettingsRepositoryImpl
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.DailyAggregateNativePlanBuilder
import com.healthmd.domain.exportengine.DailyAggregateRustPlanner
import com.healthmd.domain.exportengine.DailyAggregateTypeScriptCandidatePlanner
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactPlanComparator
import com.healthmd.domain.exportengine.ExportArtifactPlanValidationException
import com.healthmd.domain.exportengine.ExportArtifactPlanValidationIssue
import com.healthmd.domain.exportengine.artifactIdHex
import com.healthmd.domain.exportengine.ExportArtifactWriteMode
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePin
import com.healthmd.domain.exportengine.ExportRenderInput
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.NativeTypeScriptDailyShadowPlanner
import com.healthmd.domain.exportengine.QualifiedForegroundTypeScriptShadow
import com.healthmd.domain.exportengine.RustExportEngine
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidence
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowRegistryProvider
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.spyk
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import java.util.TimeZone
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The actual foreground owner and writer against an isolated provider and frozen plain steps. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class ForegroundStepFormatFamilyTest {
    @Test fun savedYearAndMonthForegroundStepMasksUseExactNativeFolderWrites(): Unit = runBlocking {
        verifyYearAndMonthMatrix(compare = false)
    }

    @Test fun qualifiedSavedYearAndMonthForegroundStepMasksCompareBeforeNativeWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic saved Year and Month foreground shadow only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_YEAR_AND_MONTH") == "1")
        verifyYearAndMonthMatrix(compare = true)
    }

    private suspend fun verifyYearAndMonthMatrix(compare: Boolean) {
        assumeTrue("Explicit synthetic saved Year and Month native writer only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_YEAR_AND_MONTH") == "1")
        val output = Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_YEAR_AND_MONTH_OUTPUT")))
        require(Files.isDirectory(output) && Files.list(output).use { it.findAny().isEmpty })
        for (variant in listOf(SettingsVariant.YEAR, SettingsVariant.MONTH)) {
            verifyMatrix(compare, variant, outputOverride = Files.createDirectory(output.resolve(variant.name.lowercase())))
        }
    }

    @Test fun savedYearMonthForegroundStepMasksUseExactNativeFolderWrites(): Unit = runBlocking {
        verifyMatrix(compare = false, variant = SettingsVariant.YEAR_MONTH)
    }

    @Test fun qualifiedSavedYearMonthForegroundFourFormatsCompareBeforeNativeWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic saved Year/Month four-format foreground shadow only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_YEAR_MONTH_FOUR_FORMATS") == "1")
        val markedMode = when (System.getenv("HEALTHMD_EXPECT_FOREGROUND_YEAR_MONTH_FOUR_FORMATS_ADMISSION")) {
            "0" -> Mode.MARKED_GUARD_CLOSED
            "1" -> Mode.MARKED
            else -> error("Explicit four-format admission expectation required")
        }
        verifyMatrix(compare = true, variant = SettingsVariant.YEAR_MONTH_FOUR_FORMATS, markedMode = markedMode)
    }

    @Test fun qualifiedSavedYearMonthForegroundStepMasksCompareBeforeNativeWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic saved Year/Month foreground shadow only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_YEAR_MONTH") == "1")
        verifyMatrix(compare = true, variant = SettingsVariant.YEAR_MONTH)
    }

    @Test fun savedIsoWeekForegroundStepMasksPreserveExactNativeFolderWrites(): Unit = runBlocking {
        verifyMatrix(compare = false, variant = SettingsVariant.ISO_WEEK_MASKS)
    }

    @Test fun qualifiedSavedIsoWeekForegroundStepMasksCompareBeforeNativeWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic ISO Week foreground shadow only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_ISO_WEEK_MASKS") == "1")
        verifyMatrix(compare = true, variant = SettingsVariant.ISO_WEEK_MASKS)
    }

    @Test fun foregroundStepMasksMatchIndependentNativeWriter(): Unit = runBlocking {
        verifyMatrix(compare = false)
    }

    @Test fun qualifiedForegroundStepMasksMatchNativeBeforeWrite(): Unit = runBlocking {
        assumeTrue("Explicit synthetic foreground shadow family only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_STEP_FORMAT_FAMILY") == "1")
        verifyMatrix(compare = true)
    }

    @Test fun metadataDisabledMarkdownAndJsonMatchNativeWriter(): Unit = runBlocking {
        verifyMatrix(compare = false, variant = SettingsVariant.METADATA_DISABLED)
    }

    @Test fun metadataDisabledStepMasksPreserveExactNativeFolderWrites(): Unit = runBlocking {
        verifyMatrix(compare = false, variant = SettingsVariant.METADATA_DISABLED_MASKS)
    }

    @Test fun qualifiedMetadataDisabledStepMasksCompareBeforeNativeWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic metadata-disabled foreground mask matrix only",
            System.getenv("HEALTHMD_COMPARE_METADATA_OFF_STEP_MASKS") == "1")
        verifyMatrix(compare = true, variant = SettingsVariant.METADATA_DISABLED_MASKS)
    }

    @Test fun qualifiedMetadataDisabledMarkdownAndJsonMatchBeforeWrite(): Unit = runBlocking {
        assumeTrue("Explicit synthetic metadata-disabled foreground shadow only",
            System.getenv("HEALTHMD_COMPARE_METADATA_DISABLED_FOREGROUND") == "1")
        verifyMatrix(compare = true, variant = SettingsVariant.METADATA_DISABLED)
    }

    @Test fun qualifiedSavedJournalAlternateFourFormatsUseExactNativeWrites(): Unit = runBlocking {
        verifyMatrix(compare = true, variant = SettingsVariant.JOURNAL_ALTERNATE_FOUR_FORMATS)
    }

    @Test fun savedJournalMarkdownAndJsonMatchNativeWriterAcrossDates(): Unit = runBlocking {
        verifyMatrix(compare = false, variant = SettingsVariant.JOURNAL_FILENAME)
    }

    @Test fun qualifiedSavedJournalMarkdownAndJsonMatchBeforeWriteAcrossDates(): Unit = runBlocking {
        assumeTrue("Explicit synthetic saved journal pair shadow only",
            System.getenv("HEALTHMD_COMPARE_JOURNAL_FOREGROUND_PAIR") == "1")
        verifyMatrix(compare = true, variant = SettingsVariant.JOURNAL_FILENAME)
    }

    @Test fun freshLosAngelesMarkdownAndJsonMatchNativeWriterAcrossDates(): Unit = runBlocking {
        verifyMatrix(compare = false, variant = SettingsVariant.LOS_ANGELES_PAIR)
    }

    @Test fun qualifiedFreshLosAngelesMarkdownAndJsonMatchBeforeWriteAcrossDates(): Unit = runBlocking {
        assumeTrue("Explicit synthetic fresh Los Angeles foreground shadow only",
            System.getenv("HEALTHMD_COMPARE_LA_FOREGROUND_PAIR") == "1")
        verifyMatrix(compare = true, variant = SettingsVariant.LOS_ANGELES_PAIR)
    }

    @Test fun manualTwoDayStepMasksAndNoDataEdgesUseExactNativeWriter(): Unit = runBlocking {
        verifyManualStepRangeMasks(compare = false)
    }

    @Test fun qualifiedManualTwoDayStepMasksAndNoDataEdgesCompareBeforeNativeWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic two-day shadow characterization only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_RANGE_MASKS") == "1")
        verifyManualStepRangeMasks(compare = true)
    }

    @Test fun manualThreeDayStepsMarkdownAndJsonPreserveNativeFolderWrites(): Unit = runBlocking {
        verifyManualStepRangeMasks(compare = false, threeDay = true)
    }

    @Test fun qualifiedManualThreeDayStepsMarkdownAndJsonCompareBeforeNativeWrites(): Unit = runBlocking {
        assumeTrue("Explicit synthetic three-day shadow only",
            System.getenv("HEALTHMD_COMPARE_FOREGROUND_THREE_DAY") == "1")
        verifyManualStepRangeMasks(compare = true, threeDay = true)
    }

    @Test fun actualThreeDayRangeParentCancellationKeepsOnlyPublishedFirstDay(): Unit = runBlocking {
        assumeTrue("Explicit synthetic owning three-day range cancellation only",
            System.getenv("HEALTHMD_CANCEL_FOREGROUND_THREE_DAY_MIDDLE") == "1")
        verifyManualStepRangeMasks(compare = true, threeDay = true, cancelMiddle = true)
    }

    private enum class RangeControl {
        UNMARKED, PRELOADED, PINNED, LOOKALIKE_PATH, ALTERNATE_ORDER,
        FIRST_ABSENT, LAST_ABSENT, EXPLICIT_INTERIOR_EMPTY, DUPLICATE_DAY,
    }

    private suspend fun verifyManualStepRangeMasks(
        compare: Boolean, threeDay: Boolean = false, cancelMiddle: Boolean = false,
    ) {
        require(!cancelMiddle || (threeDay && compare))
        val optIn = if (threeDay) "HEALTHMD_CHARACTERIZE_FOREGROUND_THREE_DAY" else
            "HEALTHMD_CHARACTERIZE_FOREGROUND_RANGE_MASKS"
        assumeTrue("Explicit synthetic manual native folder range characterization only", System.getenv(optIn) == "1")
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library.toString())
        val dates = if (threeDay) ExportOrchestrator.dateRange(LocalDate.of(2026, 7, 27), LocalDate.of(2026, 7, 29))
            else ExportOrchestrator.dateRange(LocalDate.of(2026, 3, 15), LocalDate.of(2026, 3, 16))
        val rows = if (threeDay) readThreeDayRangeRows(dates) else {
            val matrix = Files.readAllBytes(Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_STEP_FAMILY_MATRIX"))))
            assertEquals("19fa5c5d50a16092b7514ee776e416cbd45a0ac020aaf38669282d3958112c24", sha256Hex(matrix))
            Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(matrix))
                .jsonObject.getValue("cases").jsonArray.map { it.jsonObject }.associateBy { it.text("case_id") }
        }
        val outputEnv = if (threeDay) "HEALTHMD_FOREGROUND_THREE_DAY_OUTPUT" else "HEALTHMD_FOREGROUND_RANGE_MASKS_OUTPUT"
        val output = Path.of(requireNotNull(System.getenv(outputEnv)))
        require(Files.isDirectory(output) && Files.list(output).use { it.findAny().isEmpty })
        val oracleEnv = if (threeDay) "HEALTHMD_FOREGROUND_THREE_DAY_ORACLE" else "HEALTHMD_FOREGROUND_RANGE_MASKS_ORACLE"
        val oracle = if (compare) Path.of(requireNotNull(System.getenv(oracleEnv))) else null
        val context = ApplicationProvider.getApplicationContext<Application>()
        val root = Files.createTempDirectory("healthmd-native-range-masks-")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val previousZone = TimeZone.getDefault()
        val failures = mutableListOf<String>()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            assertEquals("UTC", ZoneId.systemDefault().id)
            val store = PreferenceDataStoreFactory.create(scope = scope) { root.resolve("export.preferences_pb").toFile() }
            val preferences = SettingsRepositoryImpl(store, context)
            preferences.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            preferences.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            val cases = if (threeDay) listOf("all-success" to null, "interior-absent" to dates[1]) else
                (1..15).map { "mask-${it.toString().padStart(2, '0')}" to null } +
                    listOf("first-missing" to dates.first(), "last-empty" to dates.last())
            val selectedCases = if (cancelMiddle) cases.take(1) else cases
            for ((label, missing) in selectedCases) {
                val mask = if (threeDay || missing != null) "mask-05" else label
                val folder = Files.createDirectory(output.resolve(label))
                try {
                    nativeRangeCase(dates, dates.map { rows.getValue("$it/$mask") }, missing,
                        label == "last-empty", folder, preferences, context, oracle?.resolve(label),
                        cancelMiddle = cancelMiddle)
                } catch (error: AssertionError) {
                    recordFailure(folder, label, error, failures)
                } catch (error: Exception) {
                    if (error is CancellationException) throw error
                    recordFailure(folder, label, error, failures)
                }
            }
            if (oracle != null && !cancelMiddle) {
                val controls = Files.createDirectory(output.resolve("controls"))
                val modes = if (threeDay) RangeControl.entries
                    else RangeControl.entries.takeWhile { it != RangeControl.FIRST_ABSENT }
                for (control in modes) {
                    val label = control.name.lowercase()
                    val folder = Files.createDirectory(controls.resolve(label))
                    val absent = when (control) {
                        RangeControl.FIRST_ABSENT -> dates.first()
                        RangeControl.LAST_ABSENT -> dates.last()
                        RangeControl.EXPLICIT_INTERIOR_EMPTY -> dates[1]
                        else -> null
                    }
                    val original = if (!threeDay) "mask-05" else if (control == RangeControl.EXPLICIT_INTERIOR_EMPTY)
                        "interior-absent" else "all-success"
                    try {
                        nativeRangeCase(dates, dates.map { rows.getValue("$it/mask-05") },
                            absent, control == RangeControl.EXPLICIT_INTERIOR_EMPTY,
                            folder, preferences, context, oracle.resolve(original), control)
                    } catch (error: AssertionError) {
                        recordFailure(folder, label, error, failures)
                    } catch (error: Exception) {
                        if (error is CancellationException) throw error
                        recordFailure(folder, label, error, failures)
                    }
                }
            }
        } finally {
            TimeZone.setDefault(previousZone)
            scope.coroutineContext.job.cancelAndJoin()
            root.toFile().deleteRecursively()
        }
        assertTrue("Retained native range divergences: $failures", failures.isEmpty())
    }

    private fun readThreeDayRangeRows(dates: List<LocalDate>): Map<String, JsonObject> {
        val source = TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-frozen-manual-api-eight-day-native-capture-v1.json")
        val raw = Files.readAllBytes(source)
        assertEquals(46371, raw.size)
        assertEquals("f0f2dea27360dce566ecdd2fe90e0f67579deafec922a39eaf6eb6d6f080f6c2", sha256Hex(raw))
        val corpus = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(raw)).jsonObject
        val request = corpus.getValue("case").jsonObject.getValue("captured_request").jsonObject
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.JSON)
        val saved = ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet())
        assertEquals(dates.map(LocalDate::toString), request.strings("dates").take(dates.size))
        return request.strings("records_utf8").take(dates.size).zip(dates).associate { (capture, date) ->
            val data = Json.decodeFromString(HealthData.serializer(), capture)
            assertEquals(date, data.date)
            val id = "migration-foreground-three-day-$date"
            "$date/mask-05" to buildJsonObject {
                put("capture_utf8", capture)
                put("capture_sha256", sha256Hex(capture.encodeToByteArray()))
                put("settings", Json.parseToJsonElement(Json.encodeToString(ExportSettings.serializer(), saved)))
                put("ids", buildJsonObject {
                    put("request_id", "$id-request")
                    put("session_id", "$id-session")
                })
                put("expected_artifact_paths", JsonArray(formats.map { JsonPrimitive(saved.aggregateRelativePath(date, it)) }))
            }
        }
    }

    private suspend fun nativeRangeCase(
        dates: List<LocalDate>, rows: List<JsonObject>, missing: LocalDate?, explicitEmpty: Boolean,
        output: Path, preferences: SettingsRepositoryImpl, context: Application,
        oracle: Path? = null, control: RangeControl? = null, cancelMiddle: Boolean = false,
    ) {
        val inputs = rows.map { row ->
            val capture = row.text("capture_utf8")
            assertEquals(row.text("capture_sha256"), sha256Hex(capture.encodeToByteArray()))
            Json.decodeFromString(HealthData.serializer(), capture).also {
                val steps = requireNotNull(it.activity.steps)
                assertTrue(steps > 0)
                assertEquals(HealthData(it.date, activity = ActivityData(steps = steps)), it)
            }
        }
        assertEquals(dates, inputs.map(HealthData::date))
        val present = inputs.mapNotNull {
            if (it.date != missing) it else if (explicitEmpty) HealthData(it.date) else null
        }
        val delivered = if (control == RangeControl.DUPLICATE_DAY) present + present[1] else present
        val selected = rows.zip(inputs).filter { it.second.date != missing }.map { it.first }
        val settings = Json.decodeFromString(ExportSettings.serializer(), rows.first().getValue("settings").toString())
        assertEquals(settings, Json.decodeFromString(ExportSettings.serializer(), rows.last().getValue("settings").toString()))
        val formats = settings.selectedExportFormats.sortedBy(ExportFormat::ordinal)
        assertEquals(ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet()), settings)
        val requested = when (control) {
            RangeControl.LOOKALIKE_PATH -> settings.copy(filenameFormat = "{year}-{month}-{day}")
            RangeControl.ALTERNATE_ORDER -> settings.copy(exportFormat = formats.last(),
                exportFormats = formats.reversed().toSet())
            else -> settings
        }
        preferences.updateExportSettings(requested)
        val saved = preferences.getExportSettings()
        assertEquals(requested, saved)
        assertEquals(requested.exportFormats.toList(), saved.exportFormats.toList())
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val threeDay = dates.size == 3
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = !threeDay,
            secondDay = !threeDay, julyThreeDayPair = threeDay)
        try {
            val destination = controller.get()
            val beforeIds = destination.outputIdsByPath()
            val before = destination.outputBytesByPath()
            val progress = mutableListOf<JsonObject>()
            val requests = mutableListOf<FrozenDailyAggregateExportRequest>()
            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<ExportArtifactPlan>()
            val selections = mutableListOf<LocalDailyAggregatePlanningResult>()
            val configurations = mutableListOf<ByteArray>()
            val batches = mutableListOf<ByteArray>()
            val renderInputs = mutableListOf<ExportRenderInput>()
            val candidatePlans = mutableListOf<ExportArtifactPlan>()
            val candidateDates = mutableListOf<LocalDate>()
            val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
            val trace = mutableListOf<MutableList<JsonObject>>()
            val blockedMiddle = if (cancelMiddle) CompletableDeferred<Unit>() else null
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var registryReads = 0
            var reads = 0
            var ids = 0

            val provider = mockk<HealthConnectDataProvider>()
            every { provider.providerId } returns "health_connect"
            every { provider.isBeforeFirstUnlock() } returns false
            coEvery { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                reads++
                assertEquals(dates, arg<List<LocalDate>>(0))
                assertEquals(saved.effectiveDataTypeSelection(), arg<DataTypeSelection>(1))
                assertFalse(arg<Boolean>(2))
                assertEquals(clock.zoneId, arg<ZoneId>(3))
                assertFalse(arg<Boolean>(4))
                assertEquals(clock.sleepDayAttribution, arg<SleepDayAttribution>(5))
                assertEquals(ExportDetailSelection(), arg<ExportDetailSelection>(6))
                assertTrue(destination.outputModes.isEmpty())
                delivered
            }
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), preferences)
            val core = spyk(HealthMdCoreService())
            every { core.createSemanticSession(any()) } answers {
                configurations += firstArg<ByteArray>().copyOf()
                val session: HealthMdCoreSemanticSession = callOriginal()
                spyk(session).also { forwarding ->
                    every { forwarding.processBatch(any()) } answers {
                        batches += firstArg<ByteArray>().copyOf()
                        callOriginal()
                    }
                }
            }
            val engine = spyk(RustExportEngine(core))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                renderInputs += firstArg<ExportRenderInput>()
                callOriginal()
            }
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val retained = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = engine,
                zoneIdProvider = { error("Native range must use its frozen capture clock") })
            val ownerSettings = when (control) {
                RangeControl.PRELOADED -> saved.copy(executionSleepCaptureContext = clock,
                    executionSleepCaptureAuthorityIsFrozen = true)
                RangeControl.PINNED -> {
                    val profile = AndroidExportProfile.android_frozen_v4
                    val pin = ExportEnginePin.create(ExportEngineMode.shadow, profile, clock.zoneId.id,
                        core.checkReadiness(), core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry))
                    saved.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
                }
                else -> saved
            }
            val observer = if (oracle == null) null else QualifiedForegroundTypeScriptShadow.observer(
                enabled = true,
                candidate = {
                    val candidate = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = { request ->
                            registryReads++
                            core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                        },
                        hostFactory = {
                            val host = TypeScriptDailyShadowProcessHost().also(hosts::add)
                            val frames = mutableListOf<JsonObject>().also(trace::add)
                            val middleHost = blockedMiddle != null && hosts.size == 2
                            object : TypeScriptDailyShadowHostClient by host {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    val response = host.execute(controlJSON, chunkBase64)
                                    if (Json.parseToJsonElement(response).jsonObject.getValue("ok").jsonPrimitive.boolean) {
                                        frames += buildJsonObject {
                                            put("control_utf8", controlJSON)
                                            put("chunk_base64", chunkBase64)
                                            put("response_utf8", response)
                                        }
                                        if (middleHost && frames.size == 4 &&
                                            Json.parseToJsonElement(controlJSON).jsonObject.text("op") == "commitInput") {
                                            checkNotNull(blockedMiddle).complete(Unit)
                                            CountDownLatch(1).await()
                                            error("Middle host interruption barrier returned")
                                        }
                                    }
                                    return response
                                }
                            }
                        },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        val index = candidateDates.size
                        candidateDates += request.data.date
                        assertEquals(requests[index].data.date, request.data.date)
                        assertSame(requests[index].data, request.data)
                        assertEquals(requests[index].ids, request.ids)
                        assertEquals(clock.copy(exportProfileID = "android-frozen-v4"), request.captureContext)
                        assertNull(request.suppliedPin)
                        assertTrue(ExportArtifactPlanComparator().compare(nativePlans[index], rustPlans[index]).matches)
                        val completed = nativePlans.take(index).flatMap { it.items }
                        assertEquals(completed.map { beforeIds.getValue(it.relativePath) },
                            destination.outputDocumentIds)
                        val completedBodies = completed.associate { it.relativePath to it.content }
                        val contents = destination.outputBytesByPath()
                        for ((path, bytes) in before) {
                            assertArrayEquals(completedBodies[path] ?: bytes, contents.getValue(path))
                        }
                        assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, destination.sentinelBytes())
                        candidate.plan(request).also(candidatePlans::add)
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            )
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    requests += request
                    native.plan(request).also(nativePlans::add)
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    retained.plan(request).also { rustPlans += it.plan }
                },
                idSource = DailyAggregateExportIdSource {
                    val id = selected[ids++].getValue("ids").jsonObject
                    DailyAggregateExportIds(id.text("request_id"), id.text("session_id"))
                },
                typeScriptShadowObserver = observer,
            )
            val repository = ExportRepositoryImpl(FileExportManager(context),
                MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { data, operationSettings ->
                    write(output.resolve("post-filter-${data.date}.json"), Json.encodeToString(HealthData.serializer(), data))
                    write(output.resolve("settings-${data.date}.json"),
                        Json.encodeToString(ExportSettings.serializer(), operationSettings))
                    planner.plan(data, operationSettings).also(selections::add)
                })
            val onProgress: (Int, Int, String) -> Unit = { current, total, date ->
                progress += buildJsonObject {
                    put("date", date); put("current", current); put("total", total)
                    put("written_ids", JsonArray(destination.outputDocumentIds.map(::JsonPrimitive)))
                }
            }
            val orchestrator = ExportOrchestrator(health, repository)
            if (blockedMiddle != null) {
                var returnedResult = false
                var beforeCancellation = emptyMap<String, ByteArray>()
                var idsAtBarrier = emptyList<String>()
                val reason = "fixed synthetic three-day owning range cancellation"
                coroutineScope {
                    val operation = async(Dispatchers.Default) {
                        withInteractiveRouteConsent { orchestrator.exportDates(dates, ownerSettings, onProgress) }
                            .also { returnedResult = true }
                    }
                    withTimeout(20_000) { blockedMiddle.await() }
                    assertTrue(operation.isActive)
                    beforeCancellation = destination.outputBytesByPath()
                    idsAtBarrier = destination.outputDocumentIds.toList()
                    operation.cancel(CancellationException(reason))
                    withTimeout(20_000) { operation.join() }
                    val propagated = runCatching { operation.await() }.exceptionOrNull()
                    assertTrue(propagated is CancellationException)
                    assertEquals(reason, propagated?.message)
                    assertTrue(operation.isCancelled && operation.isCompleted)
                }
                val after = destination.outputBytesByPath()
                val attemptedDates = requests.map { it.data.date }
                val afterIds = destination.outputIdsByPath()
                val archived = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(
                    Files.readAllBytes(checkNotNull(oracle).resolve("actual-range-owner.json")))).jsonObject
                val archivedDays = archived.getValue("days").jsonArray.map { it.jsonObject }
                val paths = rows.first().strings("expected_artifact_paths")
                val publishedIds = paths.map(beforeIds::getValue)
                write(output.resolve("three-day-cancellation.json"), buildJsonObject {
                    put("parent_cancellation_propagated", true)
                    put("returned_result", returnedResult)
                    put("range_reads", reads); put("id_reads", ids)
                    put("registry_reads", registryReads)
                    put("attempted_dates", JsonArray(attemptedDates.map { JsonPrimitive(it.toString()) }))
                    put("candidate_dates", JsonArray(candidateDates.map { JsonPrimitive(it.toString()) }))
                    put("candidate_plan_count", candidatePlans.size)
                    put("selection_count", selections.size); put("evidence_count", evidence.size)
                    put("native_plans_utf8", JsonArray(nativePlans.map { JsonPrimitive(planJson(it).toString()) }))
                    put("rust_plans_utf8", JsonArray(rustPlans.map { JsonPrimitive(planJson(it).toString()) }))
                    put("progress", JsonArray(progress))
                    put("before_ids", JsonObject(beforeIds.mapValues { JsonPrimitive(it.value) }))
                    put("after_ids", JsonObject(afterIds.mapValues { JsonPrimitive(it.value) }))
                    put("writes_at_barrier", JsonArray(idsAtBarrier.map(::JsonPrimitive)))
                    put("writes_after_cancel", JsonArray(destination.outputDocumentIds.map(::JsonPrimitive)))
                    put("write_modes", JsonArray(destination.outputModes.map(::JsonPrimitive)))
                    put("events", JsonArray(destination.events.map(::JsonPrimitive)))
                    put("at_barrier_sha256_by_path", JsonObject(beforeCancellation.mapValues { JsonPrimitive(sha256Hex(it.value)) }))
                    put("after_sha256_by_path", JsonObject(after.mapValues { JsonPrimitive(sha256Hex(it.value)) }))
                    put("sentinel_base64", Base64.getEncoder().encodeToString(destination.sentinelBytes()))
                    put("accepted_frames", JsonArray(trace.map(::JsonArray)))
                    put("hosts", JsonArray(hosts.map { host -> buildJsonObject {
                        put("cancel", host.cancelCalls); put("close", host.closeCalls)
                        put("alive", host.isProcessAlive); put("diagnostic_bytes", host.diagnosticBytes)
                    } }))
                }.toString())
                for ((path, bytes) in after) {
                    Files.write(output.resolve(path.substringAfterLast('/')), bytes, CREATE_NEW)
                }

                assertFalse(returnedResult)
                assertEquals(dates.take(2), attemptedDates)
                assertEquals(dates.take(2), candidateDates)
                assertEquals(1, reads); assertEquals(2, ids)
                assertEquals(2, registryReads); assertEquals(2, hosts.size)
                assertEquals(2, configurations.size); assertEquals(2, batches.size); assertEquals(2, renderInputs.size)
                assertEquals(2, nativePlans.size); assertEquals(2, rustPlans.size)
                assertEquals(1, selections.size); assertEquals(1, candidatePlans.size); assertEquals(1, evidence.size)
                assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                assertSame(nativePlans.first(), (selections.single() as LocalDailyAggregatePlanningResult.Planned).plan)
                assertEquals(publishedIds, idsAtBarrier)
                assertEquals(publishedIds, destination.outputDocumentIds)
                assertEquals(listOf("wt", "wt"), destination.outputModes)
                assertEquals(beforeIds, afterIds)
                assertEquals(dates.take(2).map(LocalDate::toString), progress.map { it.text("date") })
                assertTrue(progress.first().strings("written_ids").isEmpty())
                assertEquals(publishedIds, progress.last().strings("written_ids"))
                assertEquals(listOf(0, 1), hosts.map { it.cancelCalls })
                assertTrue(hosts.all { it.closeCalls == 1 && !it.isProcessAlive && it.diagnosticBytes == 0L })
                assertEquals(listOf(21, 4), trace.map { it.size })
                val published = nativePlans.first().items.associate { it.relativePath to it.content }
                assertEquals(before.keys, beforeCancellation.keys); assertEquals(before.keys, after.keys)
                for ((path, original) in before) {
                    assertArrayEquals(published[path] ?: original, beforeCancellation.getValue(path))
                    assertArrayEquals(beforeCancellation.getValue(path), after.getValue(path))
                }
                assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, destination.sentinelBytes())
                for (index in attemptedDates.indices) {
                    val expected = Json.parseToJsonElement(archivedDays[index].text("native_plan_utf8")).jsonObject
                    TypeScriptDailyShadowTestSupport.assertPlan(expected, nativePlans[index], 2)
                    TypeScriptDailyShadowTestSupport.assertPlan(expected, rustPlans[index], 2)
                }
                TypeScriptDailyShadowTestSupport.assertPlan(
                    Json.parseToJsonElement(archivedDays.first().text("native_plan_utf8")).jsonObject,
                    candidatePlans.single(), 2)
                coVerify(exactly = 1) { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
                coVerify(exactly = 0) { provider.fetchHealthData(any()) }
                return
            }
            val result = if (control == RangeControl.UNMARKED) {
                orchestrator.exportDates(dates, ownerSettings, onProgress)
            } else withInteractiveRouteConsent {
                orchestrator.exportDates(dates, ownerSettings, onProgress)
            }
            val after = destination.outputBytesByPath()
            val afterIds = destination.outputIdsByPath()
            val paths = selected.flatMap { it.strings("expected_artifact_paths") }
            val report = buildJsonObject {
                put("requested_dates", JsonArray(dates.map { JsonPrimitive(it.toString()) }))
                put("supplied_dates", JsonArray(delivered.map { JsonPrimitive(it.date.toString()) }))
                put("missing_day", missing?.toString())
                put("missing_provider_row_supplied", explicitEmpty)
                put("observer_configured", observer != null)
                if (observer != null) {
                    put("control", control?.name)
                    put("candidate_dates", JsonArray(candidateDates.map { JsonPrimitive(it.toString()) }))
                    put("host_creations", hosts.size)
                    put("registry_reads", registryReads)
                    put("evidence_count", evidence.size)
                    put("candidate_plans_utf8", JsonArray(candidatePlans.map { JsonPrimitive(planJson(it).toString()) }))
                    put("accepted_frames", JsonArray(trace.map(::JsonArray)))
                }
                put("range_reads", reads); put("id_reads", ids)
                put("success_count", result.successCount); put("total_count", result.totalCount)
                put("is_full_success", result.isFullSuccess); put("is_partial_success", result.isPartialSuccess)
                put("was_cancelled", result.wasCancelled)
                put("uses_durable_folder_journal", result.usesDurableFolderJournal)
                put("failed_dates", JsonArray(result.failedDateDetails.map { failure -> buildJsonObject {
                    put("date", failure.date.toString()); put("reason", failure.reason.name)
                } }))
                put("progress", JsonArray(progress))
                put("before_document_ids_by_path", JsonObject(beforeIds.mapValues { JsonPrimitive(it.value) }))
                put("after_document_ids_by_path", JsonObject(afterIds.mapValues { JsonPrimitive(it.value) }))
                put("selected_document_ids", JsonArray(destination.outputDocumentIds.map(::JsonPrimitive)))
                put("output_modes", JsonArray(destination.outputModes.map(::JsonPrimitive)))
                put("provider_events", JsonArray(destination.events.map(::JsonPrimitive)))
                put("unselected_sha256_by_path", JsonObject(after.filterKeys { it !in paths }
                    .mapValues { JsonPrimitive(sha256Hex(it.value)) }))
                put("sentinel_base64", Base64.getEncoder().encodeToString(destination.sentinelBytes()))
                put("days", JsonArray(requests.mapIndexed { index, request -> buildJsonObject {
                    put("owner_date", request.data.date.toString())
                    put("calendar_time_zone", request.captureContext?.zoneId?.id)
                    put("capture_profile", request.captureContext?.exportProfileID)
                    put("supplied_pin_present", request.suppliedPin != null)
                    put("native_plan_utf8", nativePlans.getOrNull(index)?.let(::planJson)?.toString())
                    put("rust_plan_utf8", rustPlans.getOrNull(index)?.let(::planJson)?.toString())
                    put("semantic_configurations_utf8", textArray(configurations.getOrNull(index)?.let(::listOf).orEmpty()))
                    put("semantic_batches_utf8", textArray(batches.getOrNull(index)?.let(::listOf).orEmpty()))
                    put("render_inputs", JsonArray(renderInputs.getOrNull(index)?.let { render -> listOf(buildJsonObject {
                        put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(render.configurationBytes()))
                        put("render_batches_utf8", textArray(render.renderBatches()))
                        put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(render.semanticResultBytes()))
                    }) }.orEmpty()))
                } }))
            }
            write(output.resolve("actual-range-owner.json"), report.toString())
            paths.forEachIndexed { index, path ->
                after[path]?.let { Files.write(output.resolve("document-$index.bin"), it, CREATE_NEW) }
            }

            val successfulDates = dates.filterNot { it == missing }
            assertEquals(successfulDates, requests.map { it.data.date })
            assertEquals(successfulDates.size, ids)
            assertEquals(successfulDates.size, result.successCount)
            assertEquals(dates.size, result.totalCount)
            assertEquals(missing == null, result.isFullSuccess)
            assertEquals(missing != null, result.isPartialSuccess)
            assertEquals(listOfNotNull(missing?.let { FailedDateDetail(it, ExportFailureReason.NO_HEALTH_DATA) }),
                result.failedDateDetails)
            assertEquals(ExportTarget.DEVICE_FOLDER, result.target)
            assertFalse(result.wasCancelled); assertFalse(result.usesDurableFolderJournal)
            assertTrue(result.remainingDates.isEmpty())
            assertEquals(1, reads)
            assertEquals(dates.map(LocalDate::toString), progress.map { it.text("date") })
            val orderedIds = paths.map(beforeIds::getValue)
            for ((index, date) in dates.withIndex()) {
                val previousWrites = successfulDates.count { it.isBefore(date) } * formats.size
                assertEquals(orderedIds.take(previousWrites), progress[index].strings("written_ids"))
            }
            assertEquals(List(orderedIds.size) { "wt" }, destination.outputModes)
            assertEquals(orderedIds, destination.outputDocumentIds)
            assertEquals(beforeIds, afterIds)
            assertEquals(successfulDates.size, configurations.size)
            assertEquals(successfulDates.size, batches.size)
            assertEquals(successfulDates.size, renderInputs.size)
            assertEquals(successfulDates.size, nativePlans.size)
            assertEquals(successfulDates.size, rustPlans.size)
            assertEquals(successfulDates.size, selections.size)
            for ((index, request) in requests.withIndex()) {
                assertEquals(clock, request.captureContext)
                assertEquals(ownerSettings.executionEnginePin, request.suppliedPin)
                assertEquals(AndroidExportProfile.android_frozen_v4, request.profile)
                assertEquals(ExportEngineMode.shadow, request.mode)
                assertEquals(formats, request.formats)
                assertEquals(selected[index].text("capture_utf8"),
                    Json.encodeToString(HealthData.serializer(), request.data))
                val kotlin = nativePlans[index]
                assertSame(kotlin, (selections[index] as LocalDailyAggregatePlanningResult.Planned).plan)
                assertTrue(ExportArtifactPlanComparator().compare(kotlin, rustPlans[index]).matches)
                assertEquals(selected[index].strings("expected_artifact_paths"), kotlin.items.map { it.relativePath })
                for (item in kotlin.items) {
                    assertEquals(ExportArtifactWriteMode.overwrite, item.writeMode)
                    assertArrayEquals(item.content, after.getValue(item.relativePath))
                }
            }
            before.forEach { (path, bytes) ->
                assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, bytes)
                if (path !in paths) assertArrayEquals(bytes, after.getValue(path))
            }
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, destination.sentinelBytes())
            if (oracle != null) {
                val expectComparisons = control == null
                val expectedDays = if (expectComparisons) successfulDates else emptyList()
                assertEquals(expectedDays, candidateDates)
                assertEquals(expectedDays.size, hosts.size)
                assertEquals(expectedDays.size, registryReads)
                assertEquals(expectedDays.size, evidence.size)
                val nativeReport = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(
                    Files.readAllBytes(oracle.resolve("actual-range-owner.json")))).jsonObject
                val archivedDays = nativeReport.getValue("days").jsonArray.map { it.jsonObject }
                for ((index, day) in successfulDates.withIndex()) {
                    val archived = archivedDays.single { it.text("owner_date") == day.toString() }
                    val expected = Json.parseToJsonElement(archived.text("native_plan_utf8")).jsonObject
                    TypeScriptDailyShadowTestSupport.assertPlan(expected, nativePlans[index], formats.size)
                    TypeScriptDailyShadowTestSupport.assertPlan(expected, rustPlans[index], formats.size)
                    if (expectComparisons) {
                        assertTrue((evidence[index] as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                        TypeScriptDailyShadowTestSupport.assertPlan(expected, candidatePlans[index], formats.size)
                        val host = hosts[index]
                        assertEquals(17 + formats.size * 2, trace[index].size)
                        assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
                        assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)
                    }
                }
            }
            coVerify(exactly = 1) { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            coVerify(exactly = 0) { provider.fetchHealthData(any()) }
        } finally {
            controller.shutdown()
        }
    }

    private enum class SettingsVariant(val savedFolder: FolderOrganization? = null, val expectedDirectory: String? = null) {
        DEFAULT, METADATA_DISABLED, METADATA_DISABLED_MASKS, JOURNAL_FILENAME, JOURNAL_ALTERNATE_FOUR_FORMATS,
        LOS_ANGELES_PAIR, ISO_WEEK_MASKS,
        YEAR_MONTH(FolderOrganization.BY_YEAR_MONTH, "health/2026/03"),
        YEAR_MONTH_FOUR_FORMATS(FolderOrganization.BY_YEAR_MONTH, "health/2026/03"),
        YEAR(FolderOrganization.BY_YEAR, "health/2026"),
        MONTH(FolderOrganization.BY_MONTH, "health/03"),
    }

    private enum class Mode(val compared: Boolean = false) {
        NATIVE, MARKED(true), MARKED_GUARD_CLOSED, UNMARKED, LOOKALIKE_PATH, ALTERNATE_ORDER, PINNED, PRELOADED,
        METADATA_ENABLED_MARKED(true), ALIAS_ZONE, RUST_UNAVAILABLE,
    }

    private suspend fun verifyMatrix(
        compare: Boolean,
        variant: SettingsVariant = SettingsVariant.DEFAULT,
        outputOverride: Path? = null,
        markedMode: Mode = Mode.MARKED,
    ) {
        val metadataDisabled = variant == SettingsVariant.METADATA_DISABLED
        val metadataMasks = variant == SettingsVariant.METADATA_DISABLED_MASKS
        val isoWeek = variant == SettingsVariant.ISO_WEEK_MASKS
        val journalAlternate = variant == SettingsVariant.JOURNAL_ALTERNATE_FOUR_FORMATS
        require(!journalAlternate || compare)
        val yearMonth = variant == SettingsVariant.YEAR_MONTH
        val yearMonthFourFormats = variant == SettingsVariant.YEAR_MONTH_FOUR_FORMATS
        require(markedMode == Mode.MARKED || (yearMonthFourFormats && markedMode == Mode.MARKED_GUARD_CLOSED))
        val losAngeles = variant == SettingsVariant.LOS_ANGELES_PAIR
        val optIn = when (variant) {
            SettingsVariant.DEFAULT -> "HEALTHMD_CHARACTERIZE_FOREGROUND_STEP_FORMAT_FAMILY"
            SettingsVariant.METADATA_DISABLED -> "HEALTHMD_CHARACTERIZE_METADATA_DISABLED_FOREGROUND"
            SettingsVariant.METADATA_DISABLED_MASKS -> "HEALTHMD_CHARACTERIZE_METADATA_OFF_STEP_MASKS"
            SettingsVariant.JOURNAL_FILENAME -> "HEALTHMD_CHARACTERIZE_JOURNAL_FOREGROUND_PAIR"
            SettingsVariant.JOURNAL_ALTERNATE_FOUR_FORMATS -> "HEALTHMD_COMPARE_JOURNAL_ALTERNATE_FOUR_FORMATS"
            SettingsVariant.LOS_ANGELES_PAIR -> "HEALTHMD_CHARACTERIZE_LA_FOREGROUND_PAIR"
            SettingsVariant.ISO_WEEK_MASKS -> "HEALTHMD_CHARACTERIZE_FOREGROUND_ISO_WEEK_MASKS"
            SettingsVariant.YEAR_MONTH -> "HEALTHMD_CHARACTERIZE_FOREGROUND_YEAR_MONTH"
            SettingsVariant.YEAR_MONTH_FOUR_FORMATS -> "HEALTHMD_COMPARE_FOREGROUND_YEAR_MONTH_FOUR_FORMATS"
            SettingsVariant.YEAR, SettingsVariant.MONTH -> "HEALTHMD_CHARACTERIZE_FOREGROUND_YEAR_AND_MONTH"
        }
        assumeTrue("Explicit synthetic foreground family characterization only", System.getenv(optIn) == "1")
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild())
        val library = Path.of(requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY")))
        require(Files.isRegularFile(library))
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library.toString())
        val matrix = Files.readAllBytes(Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_STEP_FAMILY_MATRIX"))))
        assertEquals("19fa5c5d50a16092b7514ee776e416cbd45a0ac020aaf38669282d3958112c24", sha256Hex(matrix))
        val rows = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(matrix))
            .jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
        val dateMasks = listOf("2026-03-08", "2026-03-15", "2026-03-16").flatMap { date ->
            (1..15).map { mask -> "$date/mask-${mask.toString().padStart(2, '0')}" }
        }
        assertEquals(dateMasks, rows.map { it.text("case_id") })

        val selected = when {
            journalAlternate -> listOf(rows.single { it.text("case_id") == "2026-03-16/mask-15" })
            yearMonthFourFormats -> listOf(rows.single { it.text("case_id") == "2026-03-15/mask-15" })
            variant.savedFolder != null -> listOf("2026-03-15/mask-02", "2026-03-15/mask-05").map { id ->
                rows.single { it.text("case_id") == id }
            }
            isoWeek -> rows.filter { it.text("case_id").startsWith("2026-03-15/") }
            variant == SettingsVariant.DEFAULT || metadataMasks -> rows
            else -> rows.filter { it.text("mask") == "5" }
        }
        val anchor = when (variant) {
            SettingsVariant.DEFAULT, SettingsVariant.YEAR_MONTH, SettingsVariant.YEAR_MONTH_FOUR_FORMATS,
            SettingsVariant.YEAR, SettingsVariant.MONTH -> null
            SettingsVariant.ISO_WEEK_MASKS -> readPairAnchor(
                selected.single { it.text("case_id") == "2026-03-15/mask-15" }.text("capture_utf8"),
                "android-frozen-iso-week-native-capture-v1.json",
                "41b3a3263a0bf2a747cd35d4c3011a9159cb940b3138b293cf9d8d836831c67d",
            )
            SettingsVariant.METADATA_DISABLED_MASKS -> readPairAnchor(
                selected.single { it.text("case_id") == "2026-03-15/mask-15" }.text("capture_utf8"),
                "android-frozen-metadata-disabled-native-capture-v1.json",
                "c0a003b5bb43b252d22b308966e89d19944dad146ebc6a884693f47b96cc54f7",
            )
            SettingsVariant.METADATA_DISABLED -> readPairAnchor(selected[1].text("capture_utf8"),
                "android-frozen-metadata-disabled-native-capture-v1.json",
                "c0a003b5bb43b252d22b308966e89d19944dad146ebc6a884693f47b96cc54f7")
            SettingsVariant.JOURNAL_ALTERNATE_FOUR_FORMATS -> null
            SettingsVariant.JOURNAL_FILENAME -> readPairAnchor(selected[1].text("capture_utf8"),
                "android-frozen-foreground-journal-filename-host-frames-v1.json",
                "0d86942273e59bad68dadbb619b5c47ac42360e080fb5a31e47b563d8d3dec7b")
            SettingsVariant.LOS_ANGELES_PAIR -> readPairAnchor(selected.first().text("capture_utf8"),
                "android-frozen-nonautc-local-native-capture-v1.json",
                "11190b0c18dde231e9b57eb1f2c032c6a906588ec62cdcd3b993650e1b338381",
                caseId = "native-local-timezone-los-angeles")
        }
        val outputVariable = when (variant) {
            SettingsVariant.DEFAULT -> "HEALTHMD_FOREGROUND_STEP_FAMILY_OUTPUT"
            SettingsVariant.METADATA_DISABLED -> "HEALTHMD_METADATA_DISABLED_FOREGROUND_OUTPUT"
            SettingsVariant.METADATA_DISABLED_MASKS -> "HEALTHMD_METADATA_OFF_STEP_MASKS_OUTPUT"
            SettingsVariant.JOURNAL_FILENAME -> "HEALTHMD_JOURNAL_FOREGROUND_PAIR_OUTPUT"
            SettingsVariant.JOURNAL_ALTERNATE_FOUR_FORMATS -> "HEALTHMD_JOURNAL_ALTERNATE_FOUR_FORMATS_OUTPUT"
            SettingsVariant.LOS_ANGELES_PAIR -> "HEALTHMD_LA_FOREGROUND_PAIR_OUTPUT"
            SettingsVariant.ISO_WEEK_MASKS -> "HEALTHMD_FOREGROUND_ISO_WEEK_MASKS_OUTPUT"
            SettingsVariant.YEAR_MONTH -> "HEALTHMD_FOREGROUND_YEAR_MONTH_OUTPUT"
            SettingsVariant.YEAR_MONTH_FOUR_FORMATS -> "HEALTHMD_FOREGROUND_YEAR_MONTH_FOUR_FORMATS_OUTPUT"
            SettingsVariant.YEAR, SettingsVariant.MONTH -> "HEALTHMD_FOREGROUND_YEAR_AND_MONTH_OUTPUT"
        }
        val output = outputOverride ?: Path.of(requireNotNull(System.getenv(outputVariable)))
        require(Files.isDirectory(output) && Files.list(output).use { it.findAny().isEmpty })
        val context = ApplicationProvider.getApplicationContext<Application>()
        val preferencesRoot = Files.createTempDirectory("healthmd-step-family-prefs-")
        val preferenceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val previousZone = TimeZone.getDefault()
        val failures = mutableListOf<String>()
        val oracle = if (compare && variant.savedFolder == null && !isoWeek && !metadataMasks && !losAngeles &&
            variant != SettingsVariant.JOURNAL_FILENAME && !journalAlternate) {
            Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_STEP_FAMILY_ORACLE")))
        } else null
        val savedFolderOracle = if (compare && variant.savedFolder != null) {
            val key = when {
                yearMonth -> "HEALTHMD_FOREGROUND_YEAR_MONTH_ORACLE"
                yearMonthFourFormats -> "HEALTHMD_FOREGROUND_YEAR_MONTH_FOUR_FORMATS_ORACLE"
                else -> "HEALTHMD_FOREGROUND_YEAR_AND_MONTH_ORACLE"
            }
            val root = Path.of(requireNotNull(System.getenv(key)))
            if (yearMonth || yearMonthFourFormats) root else root.resolve(variant.name.lowercase())
        } else null
        val isoWeekOracle = if (compare && isoWeek) {
            Path.of(requireNotNull(System.getenv("HEALTHMD_FOREGROUND_ISO_WEEK_MASKS_ORACLE")))
        } else null
        val metadataMasksOracle = if (compare && metadataMasks) {
            Path.of(requireNotNull(System.getenv("HEALTHMD_METADATA_OFF_STEP_MASKS_ORACLE")))
        } else null
        val journalAlternateOracle = if (journalAlternate) {
            Path.of(requireNotNull(System.getenv("HEALTHMD_JOURNAL_ALTERNATE_FOUR_FORMATS_ORACLE")))
        } else null
        val journalOracle = if (compare && variant == SettingsVariant.JOURNAL_FILENAME) {
            Path.of(requireNotNull(System.getenv("HEALTHMD_JOURNAL_FOREGROUND_PAIR_ORACLE")))
        } else null
        val metadataOracle = if (compare && metadataDisabled) {
            Path.of(requireNotNull(System.getenv("HEALTHMD_METADATA_DISABLED_FOREGROUND_ORACLE")))
        } else null
        val losAngelesOracle = if (compare && losAngeles) {
            Path.of(requireNotNull(System.getenv("HEALTHMD_LA_FOREGROUND_PAIR_ORACLE")))
        } else null
        try {
            val zone = if (losAngeles) "America/Los_Angeles" else "UTC"
            TimeZone.setDefault(TimeZone.getTimeZone(zone))
            assertEquals(zone, ZoneId.systemDefault().id)
            val preferences = PreferenceDataStoreFactory.create(scope = preferenceScope) {
                preferencesRoot.resolve("export.preferences_pb").toFile()
            }
            val settings = SettingsRepositoryImpl(preferences, context)
            settings.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            settings.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            val cases = selected.map { it to if (compare) markedMode else Mode.NATIVE }
            val controls = when {
                markedMode == Mode.MARKED_GUARD_CLOSED -> emptyList()
                journalAlternate -> listOf(Mode.UNMARKED, Mode.LOOKALIKE_PATH, Mode.PINNED, Mode.PRELOADED,
                    Mode.RUST_UNAVAILABLE).map { selected.single() to it }
                savedFolderOracle != null -> {
                    val controlRow = if (yearMonthFourFormats) selected.single() else
                        selected.single { it.text("case_id") == "2026-03-15/mask-02" }
                    listOf(Mode.UNMARKED, Mode.LOOKALIKE_PATH, Mode.PINNED, Mode.RUST_UNAVAILABLE).map { controlRow to it }
                }
                isoWeekOracle != null -> {
                    val basesAndCsv = selected.single { it.text("case_id") == "2026-03-15/mask-10" }
                    listOf(Mode.UNMARKED, Mode.PRELOADED, Mode.PINNED, Mode.LOOKALIKE_PATH,
                        Mode.ALTERNATE_ORDER, Mode.RUST_UNAVAILABLE).map { basesAndCsv to it }
                }
                metadataMasksOracle != null -> {
                    val basesAndCsv = rows.single { it.text("case_id") == "2026-03-16/mask-10" }
                    listOf(Mode.UNMARKED, Mode.PRELOADED, Mode.PINNED, Mode.LOOKALIKE_PATH,
                        Mode.ALTERNATE_ORDER, Mode.RUST_UNAVAILABLE).map { basesAndCsv to it }
                }
                losAngelesOracle != null -> {
                    val thirdDay = selected.single { it.text("case_id") == "2026-03-16/mask-05" }
                    listOf(Mode.UNMARKED, Mode.PRELOADED, Mode.PINNED, Mode.LOOKALIKE_PATH,
                        Mode.ALTERNATE_ORDER, Mode.ALIAS_ZONE).map { thirdDay to it }
                }
                journalOracle != null -> {
                    val thirdDay = selected.single { it.text("case_id") == "2026-03-16/mask-05" }
                    listOf(Mode.UNMARKED, Mode.PRELOADED, Mode.PINNED, Mode.LOOKALIKE_PATH).map { thirdDay to it }
                }
                metadataOracle != null -> {
                    val thirdDay = selected.single { it.text("case_id") == "2026-03-16/mask-05" }
                    val anchorDay = selected.single { it.text("case_id") == "2026-03-15/mask-05" }
                    listOf(thirdDay to Mode.UNMARKED, thirdDay to Mode.PRELOADED, thirdDay to Mode.PINNED,
                        anchorDay to Mode.METADATA_ENABLED_MARKED)
                }
                compare -> {
                    val basesOnly = rows.single { it.text("case_id") == "2026-03-16/mask-02" }
                    val basesAndCsv = rows.single { it.text("case_id") == "2026-03-16/mask-10" }
                    listOf(basesOnly to Mode.UNMARKED, basesOnly to Mode.LOOKALIKE_PATH,
                        basesAndCsv to Mode.ALTERNATE_ORDER, basesOnly to Mode.PINNED)
                }
                else -> emptyList()
            }
            for ((row, mode) in cases + controls) {
                val caseId = row.text("case_id")
                val date = caseId.substringBefore("/")
                val label = when {
                    journalAlternate && mode.compared -> caseId
                    journalAlternate -> "controls/${mode.name.lowercase()}/$caseId"
                    (metadataMasks || isoWeek || variant.savedFolder != null) &&
                        (mode == Mode.NATIVE || mode.compared || mode == Mode.MARKED_GUARD_CLOSED) -> caseId
                    variant.savedFolder != null -> "controls/${mode.name.lowercase()}/$caseId"
                    isoWeek -> "controls/${mode.name.lowercase()}/$caseId"
                    metadataMasks && (mode == Mode.NATIVE || mode.compared) -> caseId
                    metadataMasks -> "controls/${mode.name.lowercase()}/$caseId"
                    variant != SettingsVariant.DEFAULT && mode in listOf(Mode.NATIVE, Mode.MARKED) -> date
                    variant != SettingsVariant.DEFAULT -> "controls/${mode.name.lowercase()}/$date"
                    mode == Mode.NATIVE || mode.compared -> caseId
                    else -> "controls/${mode.name.lowercase()}/$caseId"
                }
                val directory = Files.createDirectories(output.resolve(label))
                val caseVariant = if (mode == Mode.METADATA_ENABLED_MARKED) SettingsVariant.DEFAULT else variant
                val expected = when (caseVariant) {
                    SettingsVariant.DEFAULT -> oracle?.resolve(caseId)
                    SettingsVariant.METADATA_DISABLED -> metadataOracle?.resolve(date)
                    SettingsVariant.METADATA_DISABLED_MASKS -> metadataMasksOracle?.resolve(caseId)
                    SettingsVariant.JOURNAL_FILENAME -> journalOracle?.resolve(date)
                    SettingsVariant.JOURNAL_ALTERNATE_FOUR_FORMATS -> journalAlternateOracle?.resolve(caseId)
                    SettingsVariant.LOS_ANGELES_PAIR -> losAngelesOracle?.resolve(date)
                    SettingsVariant.ISO_WEEK_MASKS -> isoWeekOracle?.resolve(caseId)
                    SettingsVariant.YEAR_MONTH, SettingsVariant.YEAR_MONTH_FOUR_FORMATS,
                    SettingsVariant.YEAR, SettingsVariant.MONTH -> savedFolderOracle?.resolve(caseId)
                }
                try {
                    if (mode == Mode.ALIAS_ZONE) TimeZone.setDefault(TimeZone.getTimeZone("US/Pacific"))
                    characterize(row, directory, settings, context, mode, expected, caseVariant,
                        anchor.takeUnless { caseVariant == SettingsVariant.DEFAULT ||
                            ((metadataMasks || isoWeek) && caseId != "2026-03-15/mask-15") })
                } catch (error: AssertionError) {
                    recordFailure(directory, label, error, failures)
                } catch (error: Exception) {
                    if (error is CancellationException) throw error
                    recordFailure(directory, label, error, failures)
                } finally {
                    if (mode == Mode.ALIAS_ZONE) TimeZone.setDefault(TimeZone.getTimeZone(zone))
                }
            }
        } finally {
            TimeZone.setDefault(previousZone)
            preferenceScope.coroutineContext.job.cancelAndJoin()
            check(preferencesRoot.toFile().deleteRecursively())
        }
        assertTrue("Retained marked foreground divergences: $failures", failures.isEmpty())
    }

    private fun readPairAnchor(
        expectedCapture: String,
        fixture: String,
        digest: String,
        caseId: String? = null,
    ): Map<String, JsonObject> {
        val root = TypeScriptDailyShadowTestSupport.root()
        val path = root.resolve("packages/healthmd-typescript/tests/fixtures").resolve(fixture)
        val raw = Files.readAllBytes(path)
        assertEquals(digest, sha256Hex(raw))
        val cases = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(raw)).jsonObject
            .getValue("cases").jsonArray
        val prior = if (caseId == null) cases.single().jsonObject
            else cases.map { it.jsonObject }.single { it.text("id") == caseId }
        assertEquals(expectedCapture, prior.text("capture_utf8"))
        if (caseId != null) {
            assertEquals("America/Los_Angeles", prior.text("calendar_time_zone"))
            assertTrue(prior.getValue("all_incumbent_artifact_bytes_match").jsonPrimitive.boolean)
        }
        return Json.parseToJsonElement(prior.text("artifact_plan_utf8")).jsonObject.getValue("items").jsonArray
            .map { it.jsonObject }.associateBy { it.text("relative_path") }
    }

    private suspend fun characterize(row: JsonObject, output: Path, preferences: SettingsRepositoryImpl,
        context: Application, mode: Mode, oracle: Path?, variant: SettingsVariant,
        anchor: Map<String, JsonObject>?) {
        val rawCapture = row.text("capture_utf8")
        val data = Json.decodeFromString(HealthData.serializer(), rawCapture)
        assertEquals(row.text("capture_sha256"), sha256Hex(rawCapture.encodeToByteArray()))
        val steps = requireNotNull(data.activity.steps)
        assertTrue(steps > 0)
        assertEquals(HealthData(data.date, activity = ActivityData(steps = steps)), data)
        val donorSettings = Json.decodeFromString(ExportSettings.serializer(), row.getValue("settings").toString())
        val formats = donorSettings.selectedExportFormats.sortedBy(ExportFormat::ordinal)
        assertEquals(ExportSettings(exportFormat = formats.first(), exportFormats = formats.toSet()), donorSettings)
        val journalAlternate = variant == SettingsVariant.JOURNAL_ALTERNATE_FOUR_FORMATS
        val journal = variant == SettingsVariant.JOURNAL_FILENAME || journalAlternate
        val isoWeek = variant == SettingsVariant.ISO_WEEK_MASKS
        val lookalikeTemplate = when (variant.savedFolder) {
            FolderOrganization.BY_YEAR -> "{year}"
            FolderOrganization.BY_MONTH -> "{month}"
            FolderOrganization.BY_YEAR_MONTH -> "{year}/{month}"
            else -> null
        }
        val losAngeles = variant == SettingsVariant.LOS_ANGELES_PAIR
        val requested = when (variant) {
            SettingsVariant.DEFAULT, SettingsVariant.LOS_ANGELES_PAIR -> donorSettings
            SettingsVariant.ISO_WEEK_MASKS -> donorSettings.copy(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE)
            SettingsVariant.YEAR_MONTH, SettingsVariant.YEAR_MONTH_FOUR_FORMATS, SettingsVariant.YEAR, SettingsVariant.MONTH ->
                donorSettings.copy(folderOrganization = checkNotNull(variant.savedFolder))
            SettingsVariant.METADATA_DISABLED, SettingsVariant.METADATA_DISABLED_MASKS ->
                donorSettings.copy(includeMetadata = false)
            SettingsVariant.JOURNAL_FILENAME, SettingsVariant.JOURNAL_ALTERNATE_FOUR_FORMATS ->
                donorSettings.copy(filenameFormat = "journal-{date}",
                dataTypes = DataTypeSelection().deselectAll().copy(activity = true))
        }
        val savedSettings = when (mode) {
            Mode.LOOKALIKE_PATH -> when {
                isoWeek -> requested.copy(folderStructure = "2026/Week 11")
                lookalikeTemplate != null -> requested.copy(folderStructure = lookalikeTemplate)
                else -> requested.copy(filenameFormat = if (journal) "journal-${data.date}" else "{year}-{month}-{day}")
            }
            Mode.ALTERNATE_ORDER -> requested.copy(exportFormat = formats.last(), exportFormats = formats.reversed().toSet())
            else -> requested
        }
        preferences.updateExportSettings(savedSettings)
        val settings = preferences.getExportSettings()
        assertEquals(savedSettings, settings)
        assertEquals(savedSettings.exportFormats.toList(), settings.exportFormats.toList())
        assertNull(settings.executionEnginePin)
        assertNull(settings.executionSleepCaptureContext)
        assertFalse(settings.executionEngineAuthorityIsFrozen)
        assertFalse(settings.executionSleepCaptureAuthorityIsFrozen)
        val defaultPaths = row.strings("expected_artifact_paths")
        val paths = when {
            journal -> defaultPaths.map { "health/journal-${it.substringAfterLast('/')}" }
            isoWeek -> defaultPaths.map { "health/2026/Week 11/${it.substringAfterLast('/')}" }
            variant.expectedDirectory != null ->
                defaultPaths.map { "${variant.expectedDirectory}/${it.substringAfterLast('/')}" }
            else -> defaultPaths
        }
        assertEquals(paths, formats.map { settings.aggregateRelativePath(data.date, it) })
        val ids = row.getValue("ids").jsonObject.let { DailyAggregateExportIds(it.text("request_id"), it.text("session_id")) }
        val expectedZone = when {
            mode == Mode.ALIAS_ZONE -> "US/Pacific"
            losAngeles -> "America/Los_Angeles"
            else -> "UTC"
        }
        val clock = AndroidCaptureContext(ZoneId.of(expectedZone), SleepDayAttribution.NIGHT_BEGINS)
        val seed = row.text("provider_seed")
        val originalJournalSeed = journal && seed == "usual"
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true,
            secondDay = seed == "secondDay", isoWeek = isoWeek, march8 = seed == "march8", journalNames = originalJournalSeed,
            journalPairDate = data.date.toString().takeIf { journal && !originalJournalSeed },
            folderOrganization = variant.savedFolder ?: FolderOrganization.FLAT,
            journalAlternateFourFormats = journalAlternate)
        val hosts = mutableListOf<TypeScriptDailyShadowProcessHost>()
        try {
            val destination = controller.get()
            val beforeIds = destination.outputIdsByPath()
            val before = destination.outputBytesByPath()
            val nativeRequests = mutableListOf<FrozenDailyAggregateExportRequest>()
            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val rustPlans = mutableListOf<ExportArtifactPlan>()
            val selections = mutableListOf<LocalDailyAggregatePlanningResult>()
            val configurations = mutableListOf<ByteArray>()
            val batches = mutableListOf<ByteArray>()
            val renderInputs = mutableListOf<ExportRenderInput>()
            val boundaryFailures = mutableListOf<Throwable>()
            val candidates = mutableListOf<FrozenDailyAggregateExportRequest>()
            val candidatePlans = mutableListOf<ExportArtifactPlan>()
            val accepted = mutableListOf<JsonObject>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            var registryReads = 0
            var reads = 0
            var idReads = 0

            // Real repository and stored-clock resolver. Only the provider read itself is scripted.
            val provider = mockk<HealthConnectDataProvider>()
            every { provider.providerId } returns "health_connect"
            every { provider.isBeforeFirstUnlock() } returns false
            coEvery { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } coAnswers {
                reads++
                assertEquals(listOf(data.date), arg<List<LocalDate>>(0))
                assertEquals(settings.effectiveDataTypeSelection(), arg<DataTypeSelection>(1))
                assertFalse(arg<Boolean>(2))
                assertEquals(clock.zoneId, arg<ZoneId>(3))
                assertFalse(arg<Boolean>(4))
                assertEquals(clock.sleepDayAttribution, arg<SleepDayAttribution>(5))
                assertEquals(ExportDetailSelection(), arg<ExportDetailSelection>(6))
                assertTrue(destination.outputModes.isEmpty())
                listOf(data)
            }
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), preferences)
            val core = spyk(HealthMdCoreService())
            val pinned = if (mode == Mode.PINNED) {
                val profile = AndroidExportProfile.android_frozen_v4
                if (journalAlternate) {
                    val snapshot = Files.readAllBytes(Path.of(requireNotNull(
                        System.getenv("HEALTHMD_JOURNAL_ALTERNATE_PERSISTED_PIN_SNAPSHOT"))))
                    assertEquals("5d272a44187d6decbf780d228115b1b9580af828466294f6b643607ec5110b10", sha256Hex(snapshot))
                    val saved = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(snapshot))
                        .jsonObject.getValue("enginePin")
                    Json.decodeFromString(ExportEnginePin.serializer(), saved.toString()).also {
                        assertEquals(ExportEngineMode.shadow, it.engine)
                        assertEquals(profile, it.profile)
                        assertEquals(clock.zoneId.id, it.ianaTimeZone)
                        assertEquals("c2745e940ea23baa16dcf58d816f75fc26644cfe", it.coreSourceRevision)
                    }
                } else ExportEnginePin.create(ExportEngineMode.shadow, profile, clock.zoneId.id,
                    core.checkReadiness(), core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry))
            } else null
            val ownerSettings = when {
                pinned != null -> settings.copy(executionEnginePin = pinned, executionEngineAuthorityIsFrozen = true)
                mode == Mode.PRELOADED -> settings.copy(executionSleepCaptureContext = clock,
                    executionSleepCaptureAuthorityIsFrozen = true)
                else -> settings
            }
            every { core.createSemanticSession(any()) } answers {
                configurations += firstArg<ByteArray>().copyOf()
                val session: HealthMdCoreSemanticSession = callOriginal()
                spyk(session).also { forwarding ->
                    every { forwarding.processBatch(any()) } answers {
                        batches += firstArg<ByteArray>().copyOf()
                        callOriginal()
                    }
                }
            }
            val engine = spyk(RustExportEngine(core))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                renderInputs += firstArg<ExportRenderInput>()
                callOriginal()
            }
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val retained = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = engine,
                zoneIdProvider = { error("Fresh native owner must use its captured $expectedZone context") })
            val observer = if (oracle == null) null else QualifiedForegroundTypeScriptShadow.observer(
                enabled = true,
                candidate = {
                    val candidate = NativeTypeScriptDailyShadowPlanner(
                        registryProvider = TypeScriptDailyShadowRegistryProvider { request ->
                            registryReads++
                            core.getMetricRegistry(request.profile.coreProfile, request.profile.contractVersions.registry)
                        },
                        hostFactory = TypeScriptDailyShadowHostFactory {
                            val host = TypeScriptDailyShadowProcessHost().also(hosts::add)
                            object : TypeScriptDailyShadowHostClient by host {
                                override fun execute(controlJSON: String, chunkBase64: String): String {
                                    val response = host.execute(controlJSON, chunkBase64)
                                    if (Json.parseToJsonElement(response).jsonObject.getValue("ok").jsonPrimitive.boolean) {
                                        accepted += buildJsonObject {
                                            put("control_utf8", controlJSON)
                                            put("chunk_base64", chunkBase64)
                                            put("response_utf8", response)
                                        }
                                    }
                                    return response
                                }
                            }
                        },
                    )
                    DailyAggregateTypeScriptCandidatePlanner { request ->
                        candidates += request
                        assertTrue(destination.outputModes.isEmpty())
                        assertEquals(beforeIds, destination.outputIdsByPath())
                        val currentBytes = destination.outputBytesByPath()
                        assertEquals(before.keys, currentBytes.keys)
                        before.forEach { (path, body) -> assertArrayEquals(body, currentBytes.getValue(path)) }
                        assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, destination.sentinelBytes())
                        candidate.plan(request).also(candidatePlans::add)
                    }
                },
                evidence = TypeScriptDailyShadowEvidenceSink(evidence::add),
            )
            val capturePlanner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request ->
                    nativeRequests += request
                    try { native.plan(request).also(nativePlans::add) }
                    catch (error: Exception) { boundaryFailures += error; throw error }
                },
                rustPlanner = DailyAggregateRustPlanner { request ->
                    if (mode == Mode.RUST_UNAVAILABLE) error("Synthetic retained planner unavailable")
                    try { retained.plan(request).also { rustPlans += it.plan } }
                    catch (error: Exception) { boundaryFailures += error; throw error }
                },
                idSource = DailyAggregateExportIdSource { idReads++; ids },
                typeScriptShadowObserver = observer,
            )
            val repository = ExportRepositoryImpl(FileExportManager(context),
                MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(), preferences,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { captured, operationSettings ->
                    write(output.resolve("post-filter-capture.json"), Json.encodeToString(HealthData.serializer(), captured))
                    write(output.resolve("operation-settings.json"),
                        Json.encodeToString(ExportSettings.serializer(), operationSettings))
                    capturePlanner.plan(captured, operationSettings).also(selections::add)
                })
            val orchestrator = ExportOrchestrator(health, repository)
            val result = if (mode == Mode.UNMARKED) {
                orchestrator.exportDates(listOf(data.date), ownerSettings)
            } else withInteractiveRouteConsent {
                orchestrator.exportDates(listOf(data.date), ownerSettings)
            }
            val after = destination.outputBytesByPath()
            val base64 = Base64.getEncoder()
            val observed = buildJsonObject {
                put("case_id", row.text("case_id"))
                put("capture_calls", reads); put("id_reads", idReads)
                put("result_full_success", result.isFullSuccess)
                put("actual_capture_utf8", nativeRequests.singleOrNull()?.let {
                    Json.encodeToString(HealthData.serializer(), it.data)
                })
                put("calendar_time_zone", nativeRequests.singleOrNull()?.captureContext?.zoneId?.id)
                put("capture_profile", nativeRequests.singleOrNull()?.captureContext?.exportProfileID)
                put("supplied_pin_present", nativeRequests.singleOrNull()?.suppliedPin != null)
                put("native_plan_utf8", nativePlans.singleOrNull()?.let(::planJson)?.toString())
                put("rust_plan_utf8", rustPlans.singleOrNull()?.let(::planJson)?.toString())
                put("semantic_configurations_utf8", textArray(configurations))
                put("semantic_batches_utf8", textArray(batches))
                put("render_inputs", JsonArray(renderInputs.map { render -> buildJsonObject {
                    put("render_configuration_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(render.configurationBytes()))
                    put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(render.semanticResultBytes()))
                    put("render_batches_utf8", textArray(render.renderBatches()))
                } }))
                put("provider_events", JsonArray(destination.events.map(::JsonPrimitive)))
                put("before_document_ids_by_path", JsonObject(beforeIds.mapValues { JsonPrimitive(it.value) }))
                put("after_document_ids_by_path", JsonObject(destination.outputIdsByPath().mapValues {
                    JsonPrimitive(it.value)
                }))
                put("selected_document_ids", JsonArray(destination.outputDocumentIds.map(::JsonPrimitive)))
                put("output_modes", JsonArray(destination.outputModes.map(::JsonPrimitive)))
                put("unselected_sha256_by_path", JsonObject(after.filterKeys { it !in paths }.mapValues {
                    JsonPrimitive(sha256Hex(it.value))
                }))
                put("sentinel_base64", base64.encodeToString(destination.sentinelBytes()))
                put("boundary_failure_classes", JsonArray(boundaryFailures.map { JsonPrimitive(it.javaClass.name) }))
                if (losAngeles) {
                    put("foreground_proof", "fresh-los-angeles-markdown-json")
                    put("observer_configured", observer != null)
                }
                if (oracle != null || journalAlternate) {
                    if (journalAlternate || variant == SettingsVariant.YEAR_MONTH_FOUR_FORMATS) {
                        put("observer_configured", observer != null)
                    }
                    if (journalAlternate && pinned != null) {
                        put("supplied_core_source_revision", pinned.coreSourceRevision)
                    }
                    put("owner_mode", mode.name)
                    put("candidate_requests", candidates.size)
                    put("host_creations", hosts.size)
                    put("registry_reads", registryReads)
                    put("evidence_count", evidence.size)
                    put("candidate_plan_utf8", candidatePlans.singleOrNull()?.let(::planJson)?.toString())
                    put("accepted_candidate_frames", JsonArray(accepted))
                }
            }
            write(output.resolve("actual-owner.json"), observed.toString())
            paths.forEachIndexed { index, path ->
                Files.write(output.resolve("document-$index.bin"), after.getValue(path), CREATE_NEW)
            }

            boundaryFailures.firstOrNull()?.let { throw it }
            assertEquals(1, reads); assertEquals(1, idReads)
            assertArrayEquals(rawCapture.encodeToByteArray(), Files.readAllBytes(output.resolve("post-filter-capture.json")))
            assertEquals(rawCapture, observed.text("actual_capture_utf8"))
            val request = nativeRequests.single()
            assertEquals(clock, request.captureContext)
            assertEquals(pinned, request.suppliedPin)
            assertEquals(AndroidExportProfile.android_frozen_v4, request.profile)
            assertEquals(formats, request.formats)
            assertEquals(settings.includeMetadata, request.includeMetadata)
            assertTrue(result.isFullSuccess)
            assertEquals(1, result.successCount); assertEquals(1, result.totalCount)
            assertFalse(result.usesDurableFolderJournal)
            assertFalse(result.wasCancelled)
            assertTrue(result.failedDateDetails.isEmpty())
            val kotlin = nativePlans.single()
            val rust = if (mode == Mode.RUST_UNAVAILABLE) {
                assertTrue(rustPlans.isEmpty())
                null
            } else rustPlans.single()
            if (losAngeles) {
                val verifiedSettings = mode !in setOf(Mode.PINNED, Mode.LOOKALIKE_PATH,
                    Mode.ALTERNATE_ORDER, Mode.ALIAS_ZONE)
                assertEquals(verifiedSettings, request.usesFreshLosAngelesStepPair)
            }
            if (isoWeek || variant.savedFolder != null) {
                if (variant.savedFolder != null) {
                    assertEquals(variant.savedFolder, settings.folderOrganization)
                    assertEquals(if (mode == Mode.LOOKALIKE_PATH) lookalikeTemplate else "", settings.folderStructure)
                    val expectedProof = variant.savedFolder.takeUnless {
                        mode == Mode.PINNED || mode == Mode.LOOKALIKE_PATH || mode == Mode.MARKED_GUARD_CLOSED
                    }
                    assertEquals(expectedProof, request.defaultNestedStepFolder)
                    assertEquals(expectedProof == FolderOrganization.BY_YEAR_MONTH, request.usesDefaultYearMonthStepFormats)
                    assertFalse(request.usesCanonicalIsoWeekFolder)
                    assertFalse(request.usesDefaultIsoWeekStepFormats)
                    assertEquals(variant.expectedDirectory, request.aggregateSubfolder)
                } else {
                    assertEquals(mode != Mode.LOOKALIKE_PATH, request.usesCanonicalIsoWeekFolder)
                    val exactSettings = mode !in setOf(Mode.PINNED, Mode.LOOKALIKE_PATH, Mode.ALTERNATE_ORDER)
                    assertEquals(exactSettings, request.usesDefaultIsoWeekStepFormats)
                    assertEquals("health/2026/Week 11", request.aggregateSubfolder)
                }
                if (oracle == null) {
                    assertNull(observer)
                    assertTrue(candidates.isEmpty() && hosts.isEmpty() && evidence.isEmpty())
                    assertEquals(0, registryReads)
                }
                val firstWrite = destination.events.indexOfFirst { it.endsWith(":wt") }
                assertTrue(firstWrite > 0)
                val lookups = destination.events.take(firstWrite)
                val healthFolder = lookups.indexOf("query-children:${ForegroundOwnedDocumentsProvider.HEALTH_ID}")
                val isoYear = lookups.indexOf("query-children:${ForegroundOwnedDocumentsProvider.ISO_YEAR_ID}")
                val isoWeekFolder = lookups.indexOf("query-children:${ForegroundOwnedDocumentsProvider.ISO_WEEK_ID}")
                assertTrue(healthFolder >= 0)
                when (variant.savedFolder) {
                    FolderOrganization.BY_YEAR -> assertTrue(isoYear > healthFolder && isoWeekFolder == -1)
                    FolderOrganization.BY_MONTH -> assertTrue(isoYear == -1 && isoWeekFolder > healthFolder)
                    else -> assertTrue(isoYear > healthFolder && isoWeekFolder > isoYear)
                }
            }
            if (journal) {
                val verifiedSettings = mode != Mode.LOOKALIKE_PATH && mode != Mode.PINNED
                assertEquals(verifiedSettings, request.usesVerifiedJournalFilename)
                assertEquals(verifiedSettings && !journalAlternate, request.usesVerifiedJournalPair)
            }
            val anchorDate = if (losAngeles) LocalDate.of(2026, 3, 8) else LocalDate.of(2026, 3, 15)
            if (anchor != null && data.date == anchorDate) {
                val selected = planJson(kotlin).getValue("items").jsonArray.map { it.jsonObject }
                val anchored = paths.map(anchor::getValue)
                if (losAngeles) {
                    // The four-format anchor used a different request/session. Existing file bytes
                    // remain immutable. This pair's IDs must agree independently in Kotlin and Rust.
                    assertEquals(anchored.map { JsonObject(it - "artifact_id") },
                        selected.map { JsonObject(it - "artifact_id") })
                } else {
                    assertEquals(anchored, selected)
                }
            }
            if (losAngeles && oracle == null) {
                assertNull(observer)
                assertTrue(candidates.isEmpty() && hosts.isEmpty() && evidence.isEmpty())
                assertEquals(0, registryReads)
            }
            val winner = selections.single() as LocalDailyAggregatePlanningResult.Planned
            assertEquals(ExportEngineMode.shadow, winner.mode)
            assertSame(kotlin, winner.plan)
            if (rust != null) assertTrue(ExportArtifactPlanComparator().compare(kotlin, rust).matches)
            assertEquals(paths, kotlin.items.map { it.relativePath })
            assertEquals(beforeIds, destination.outputIdsByPath())
            assertEquals(paths.map(beforeIds::getValue), destination.outputDocumentIds)
            assertEquals(List(formats.size) { "wt" }, destination.outputModes)
            if (rust != null) {
                assertEquals(1, configurations.size)
                assertEquals(1, batches.size)
                assertEquals(1, renderInputs.single().renderBatches().size)
            } else {
                assertTrue(configurations.isEmpty() && batches.isEmpty() && renderInputs.isEmpty())
            }
            for (item in kotlin.items) {
                assertEquals(ExportArtifactWriteMode.overwrite, item.writeMode)
                assertArrayEquals(item.content, after.getValue(item.relativePath))
            }
            before.forEach { (path, bytes) ->
                assertArrayEquals(ForegroundOwnedDocumentsProvider.OLD_TARGET, bytes)
                if (path !in paths) assertArrayEquals(bytes, after.getValue(path))
            }
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, destination.sentinelBytes())
            if (oracle != null) {
                val oraclePath = oracle.resolve("standalone-rust.stdout")
                val rustRows = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(Files.readAllBytes(oraclePath)))
                    .jsonObject.getValue("results").jsonArray
                val full = rustRows.last().jsonObject
                val expected = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(
                    Base64.getDecoder().decode(full.text("bytes_base64")))).jsonObject
                TypeScriptDailyShadowTestSupport.assertPlan(expected, kotlin, formats.size)
                if (rust != null) TypeScriptDailyShadowTestSupport.assertPlan(expected, rust, formats.size)
                if (mode.compared) {
                    val comparison = evidence.single() as TypeScriptDailyShadowEvidence.Compared
                    assertTrue(comparison.comparison.matches)
                    assertEquals(1, registryReads)
                    val candidate = candidates.single()
                    assertSame(request.data, candidate.data)
                    assertEquals(request.ids, candidate.ids)
                    assertNull(candidate.suppliedPin)
                    assertEquals(clock.copy(exportProfileID = "android-frozen-v4"), candidate.captureContext)
                    assertEquals(formats, candidate.formats)
                    assertEquals(paths, formats.map(candidate::relativePath))
                    TypeScriptDailyShadowTestSupport.assertPlan(expected, candidatePlans.single(), formats.size)
                    val host = hosts.single()
                    val render = renderInputs.single()
                    val uploads = configurations + batches + listOf(render.configurationBytes()) + render.renderBatches()
                    assertEquals(listOf("semantic_configuration", "semantic_batch", "render_configuration", "render_batch"),
                        host.uploads.map { it.first })
                    assertEquals(uploads.size, host.uploads.size)
                    uploads.zip(host.uploads).forEach { (bytes, upload) -> assertArrayEquals(bytes, upload.second) }
                    val semantic = ByteArrayOutputStream()
                    host.semanticReads.forEach { (offset, bytes) -> assertEquals(semantic.size(), offset); semantic.write(bytes) }
                    assertArrayEquals(render.semanticResultBytes(), semantic.toByteArray())
                    assertEquals(17 + formats.size * 2, accepted.size)
                    assertEquals(1, host.closeCalls); assertEquals(0, host.cancelCalls)
                    assertFalse(host.isProcessAlive); assertEquals(0L, host.diagnosticBytes)

                    if (variant == SettingsVariant.YEAR_MONTH_FOUR_FORMATS ||
                        row.text("case_id") == "2026-03-16/mask-03" ||
                        (isoWeek && row.text("case_id") == "2026-03-15/mask-10") ||
                        ((journal || losAngeles) && row.text("case_id") == "2026-03-16/mask-05")) {
                        val reordered = ExportArtifactPlan(kotlin.schema, kotlin.artifactPlanVersion, kotlin.requestId,
                            kotlin.sessionId, kotlin.profile, kotlin.items.reversed())
                        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                            checkNotNull(observer).observe(request, reordered)
                        }
                        assertEquals(1, candidates.size); assertEquals(1, hosts.size)
                    }
                } else {
                    assertTrue(evidence.isEmpty()); assertTrue(candidates.isEmpty()); assertTrue(hosts.isEmpty())
                    assertTrue(accepted.isEmpty()); assertEquals(0, registryReads)
                }
            }
            if (journalAlternate) {
                val counts = listOf(evidence.size, candidates.size, hosts.size, accepted.size, registryReads)
                val pathIssue = assertThrows(ExportArtifactPlanValidationException::class.java) {
                    kotlin.items.first().copy(relativePath = "../journal-2026-03-16.md")
                }
                assertEquals(ExportArtifactPlanValidationIssue.RELATIVE_PATH, pathIssue.issue)
                val first = kotlin.items.first()
                val crossed = "health/journal-2026-03-15.md"
                val crossedItem = first.copy(
                    relativePath = crossed,
                    artifactId = artifactIdHex(kotlin.requestId, kotlin.sessionId, kotlin.profile, crossed,
                        first.mediaType, first.writeMode, first.sha256),
                )
                val crossedPlan = ExportArtifactPlan(kotlin.schema, kotlin.artifactPlanVersion, kotlin.requestId,
                    kotlin.sessionId, kotlin.profile, listOf(crossedItem) + kotlin.items.drop(1))
                QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date, freshSingleDay = true) {
                    checkNotNull(observer).observe(request, crossedPlan)
                }
                assertEquals(counts, listOf(evidence.size, candidates.size, hosts.size, accepted.size, registryReads))
                assertEquals(paths.map(beforeIds::getValue), destination.outputDocumentIds)
            }
            coVerify(exactly = 1) { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            coVerify(exactly = 0) { provider.fetchHealthData(any()) }
        } finally {
            hosts.filter { it.isProcessAlive }.forEach { it.close() }
            controller.shutdown()
        }
    }

    private fun planJson(plan: ExportArtifactPlan): JsonObject = buildJsonObject {
        put("schema", plan.schema)
        put("artifact_plan_version", plan.artifactPlanVersion.toLong())
        put("request_id", plan.requestId)
        put("session_id", plan.sessionId)
        put("profile", plan.profile.name)
        put("total_byte_count", plan.totalByteCount.toLong())
        put("items", JsonArray(plan.items.map { item -> buildJsonObject {
            put("artifact_id", item.artifactId)
            put("relative_path", item.relativePath)
            put("media_type", item.mediaType)
            put("write_mode", item.writeMode.name)
            put("byte_count", item.byteCount.toLong())
            put("sha256", item.sha256)
            put("content_base64", Base64.getEncoder().encodeToString(item.content))
        } }))
    }

    private fun recordFailure(directory: Path, label: String, error: Throwable, failures: MutableList<String>) {
        write(directory.resolve("verification-failure.txt"), error.stackTraceToString())
        failures += "$label:${error.javaClass.simpleName}"
    }

    private fun textArray(bytes: List<ByteArray>) =
        JsonArray(bytes.map { JsonPrimitive(TypeScriptDailyShadowTestSupport.strictUtf8(it)) })

    private fun write(path: Path, value: String) { Files.write(path, value.encodeToByteArray(), CREATE_NEW) }
    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
    private fun JsonObject.strings(key: String) = getValue(key).jsonArray.map { it.jsonPrimitive.content }
}
