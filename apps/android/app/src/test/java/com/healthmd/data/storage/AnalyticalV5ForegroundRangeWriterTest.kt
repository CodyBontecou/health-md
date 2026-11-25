package com.healthmd.data.storage

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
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
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportRenderInput
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.NativeTypeScriptSparseV5FramedPlanner
import com.healthmd.domain.exportengine.NativeTypeScriptV5BoundPlanner
import com.healthmd.domain.exportengine.QualifiedForegroundSparseV5Shadow
import com.healthmd.domain.exportengine.QualifiedForegroundV5BoundShadow
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidence
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.V5BoundComparison
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import com.healthmd.export.ExportSignatureFixtures
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import java.util.TimeZone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class AnalyticalV5ForegroundRangeWriterTest {
    private enum class Admission { FRESH, UNMARKED, RECOVERED, DUPLICATE, FOREIGN, CROSSED }

    @Test fun comparesTwoCapturedDaysAcrossEveryFormatSelection() = withFixtures { data, plans ->
        for (scope in V5BoundComparison.entries) verify(data, plans, scope, 2)
    }

    @Test fun comparesPresentDaysWithoutWritingTheEmptyDay() = withFixtures { data, plans ->
        for (scope in V5BoundComparison.entries) verify(data, plans, scope, 3)
    }

    @Test fun preservesNativeWritesWhenRangeOrSecondBindingIsRejected() = withFixtures { data, plans ->
        for (admission in Admission.entries - Admission.FRESH) {
            verify(data, plans, V5BoundComparison.FOUR_FORMATS, 3, admission)
        }
    }

    @Test fun routesEachMixedOrStepsOnlyDayToItsOwnComparison() = withFixtures { data, plans ->
        val fixture = checkNotNull(javaClass.getResourceAsStream(
            "/export-contract/android-v5-sparse-foreground-range-native-v1.json")).use { it.readBytes() }
        assertEquals("14ffe55bbbe311ebcfda913264f6eb21675e47e0726c25180e17d340f53f942b", sha(fixture))
        val sparsePlans = Json.parseToJsonElement(fixture.decodeToString()).jsonObject.getValue("plans").jsonObject
        assertEquals(4, sparsePlans.size)
        for (scope in listOf(V5BoundComparison.RICH_JSON, V5BoundComparison.RICH_PAIR)) {
            for (mask in 0..3) {
                val captured = data.mapIndexed { index, day ->
                    if (mask and (1 shl index) == 0) day
                    else HealthData(day.date, activity = ActivityData(steps = checkNotNull(day.activity.steps)))
                }
                val sparseDates = captured.filterIndexed { index, _ -> mask and (1 shl index) != 0 }
                    .map { it.date }.toSet()
                verify(captured, plans, scope, 2, sparseDates = sparseDates, sparsePlans = sparsePlans)
                verify(captured, plans, scope, 3, sparseDates = sparseDates, sparsePlans = sparsePlans)
                if (mask == 3) {
                    for (admission in listOf(Admission.UNMARKED, Admission.RECOVERED, Admission.DUPLICATE, Admission.FOREIGN)) {
                        verify(captured, plans, scope, 3, admission, sparseDates, sparsePlans)
                    }
                }
            }
        }
    }

    @Test fun comparesLongerRangesAcrossTheNativeProviderChunkBoundary() = withFixtures { data, plans ->
        val bytes = checkNotNull(javaClass.getResourceAsStream(
            "/export-contract/android-v5-chunked-foreground-range-native-v1.json")).use { it.readBytes() }
        assertEquals("7f5c6cb5a3d7eb9b9bf71d3c614273736642826ba547a4f445ebdf4f46262e49", sha(bytes))
        val sparsePlans = Json.parseToJsonElement(bytes.decodeToString()).jsonObject.getValue("plans").jsonObject
        assertEquals(15, sparsePlans.size)
        val first = data.first()
        val steps = HealthData(first.date, activity = ActivityData(steps = checkNotNull(first.activity.steps)))
        val mixed = listOf(steps, data.last())
        for ((days, leadingEmpty) in listOf(4 to 1, 31 to 29)) {
            for (scope in V5BoundComparison.entries) {
                verify(data, plans, scope, days, leadingEmpty = leadingEmpty)
                verify(mixed, plans, scope, days, sparseDates = setOf(first.date), sparsePlans = sparsePlans,
                    leadingEmpty = leadingEmpty)
            }
        }
    }

    @Test fun keepsComparisonInTheValidChunkWhenAnotherChunkIsMalformed() = withFixtures { data, plans ->
        for (fault in listOf(Admission.DUPLICATE, Admission.FOREIGN)) {
            for (chunk in 0..1) {
                verify(data, plans, V5BoundComparison.FOUR_FORMATS, 31, fault, leadingEmpty = 29, malformedChunk = chunk)
            }
        }
    }

    private fun withFixtures(block: suspend (List<HealthData>, JsonObject) -> Unit): Unit = runBlocking {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue(NativeTypeScriptSparseV5FramedPlanner.isEnabled() && library != null && Files.isRegularFile(Path.of(library)))
        val property = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val previous = System.getProperty(property)
        val zone = TimeZone.getDefault()
        val locale = Locale.getDefault()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            Locale.setDefault(Locale.US)
            System.setProperty(property, requireNotNull(library))
            val second = Files.readAllBytes(TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-v5-rich-march16-native-capture-v1.json"))
            assertEquals("7d135de1ad01428a4b6415d666f1d3acedc0747ca2871c264cb8683950cacfe2", sha(second))
            val data = listOf(ExportSignatureFixtures.syntheticDay,
                Json.decodeFromString(HealthData.serializer(), second.decodeToString(throwOnInvalidSequence = true)))
            val fixture = checkNotNull(javaClass.getResourceAsStream(
                "/export-contract/android-v5-foreground-range-native-v1.json")).use { it.readBytes() }
            assertEquals("72a2e946075d2d4255aea316cb9ee1db38cd1011025781b949e4d4695833328b", sha(fixture))
            val plans = Json.parseToJsonElement(fixture.decodeToString()).jsonObject.getValue("plans").jsonObject
            assertEquals(30, plans.size)
            block(data, plans)
        } finally {
            TimeZone.setDefault(zone)
            Locale.setDefault(locale)
            if (previous == null) System.clearProperty(property) else System.setProperty(property, previous)
        }
    }

    private suspend fun verify(
        data: List<HealthData>, plans: JsonObject, selection: V5BoundComparison, days: Int,
        admission: Admission = Admission.FRESH,
        sparseDates: Set<LocalDate> = emptySet(),
        sparsePlans: JsonObject = JsonObject(emptyMap()),
        leadingEmpty: Int = 0,
        malformedChunk: Int = 0,
    ) {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val storeRoot = Files.createTempDirectory("healthmd-v5-range-settings-").toFile()
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true, secondDay = true)
        try {
            val destination = controller.get()
            val initial = destination.outputBytesByPath()
            val ids = destination.outputIdsByPath()
            val sentinel = destination.sentinelBytes()
            val settings = SettingsRepositoryImpl(PreferenceDataStoreFactory.create(scope = storeScope) {
                storeRoot.resolve("export.preferences_pb")
            }, context)
            settings.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            settings.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            settings.updateExportSettings(ExportSettings(exportFormat = selection.formats.first(),
                exportFormats = selection.formats.toSet(), formatCustomization = FormatCustomization.analyticalDefault().copy(
                    unitPreference = UnitPreference.IMPERIAL)))
            val saved = settings.getExportSettings()
            val ownerDates = data.map { it.date }
            val firstRequested = ownerDates.first().minusDays(leadingEmpty.toLong())
            val dates = List(days) { firstRequested.plusDays(it.toLong()) }
            val chunks = dates.chunked(30)
            val provider = mockk<HealthConnectDataProvider>()
            every { provider.providerId } returns "health_connect"
            every { provider.isBeforeFirstUnlock() } returns false
            coEvery { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
                val requested = firstArg<List<LocalDate>>()
                val owned = data.filter { it.date in requested }
                if (requested != chunks[malformedChunk]) owned
                else when (admission) {
                    Admission.DUPLICATE -> owned + owned.first()
                    Admission.FOREIGN -> owned + (data.firstOrNull { it.date !in requested }
                        ?: HealthData(dates.last().plusDays(1)))
                    else -> owned
                }
            }
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), settings)
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val nativePlans = mutableListOf<ExportArtifactPlan>()
            val writtenPlans = mutableListOf<ExportArtifactPlan>()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val observedDates = mutableListOf<LocalDate>()
            val observedSparseDates = mutableListOf<LocalDate>()
            var firstBinding: ExportRenderInput? = null
            var starts = 0
            fun observeDate(date: LocalDate) {
                val completedWrites = nativePlans.dropLast(1).flatMap { plan -> plan.items.map { ids.getValue(it.relativePath) } }
                assertEquals(completedWrites, destination.outputDocumentIds)
                observedDates += date
            }
            val observer = checkNotNull(QualifiedForegroundV5BoundShadow.observer(
                TypeScriptDailyShadowEvidenceSink(evidence::add),
            ) { scope, request, input ->
                assertEquals(selection, scope)
                assertEquals(request.ids.requestId, input.requestId)
                assertEquals(request.ids.sessionId, input.sessionId)
                checkNotNull(input.v5CapturedSemanticInput)
                observeDate(request.data.date)
                val binding = if (admission == Admission.CROSSED && observedDates.size == 2) checkNotNull(firstBinding) else input
                if (firstBinding == null) firstBinding = input
                NativeTypeScriptV5BoundPlanner(scope) {
                    starts++
                    TypeScriptDailyShadowProcessHost(boundScope = scope, captured = true)
                }.plan(request, binding)
            })
            val core = HealthMdCoreService()
            val sparseObserver = QualifiedForegroundSparseV5Shadow.observer(TypeScriptDailyShadowEvidenceSink(evidence::add)) {
                request, ownerSettings ->
                observeDate(request.data.date)
                observedSparseDates += request.data.date
                val profile = AndroidExportProfile.android_analytical_v5
                val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                NativeTypeScriptSparseV5FramedPlanner(hostFactory = {
                    starts++
                    TypeScriptDailyShadowProcessHost()
                }).planForeground(request, ownerSettings, registry)
            }
            val retained = HealthMdRustDailyAggregatePlanner(coreService = core)
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = { native.plan(it).also(nativePlans::add) },
                rustPlanner = { retained.plan(it) },
                foregroundV5BoundShadowObserver = observer,
                foregroundSparseV5TypeScriptShadowObserver = sparseObserver,
            )
            val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(), JsonExporter(),
                CsvExporter(), ObsidianBasesExporter(), settings,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { captured, operationSettings ->
                    (planner.plan(captured, operationSettings) as LocalDailyAggregatePlanningResult.Planned)
                        .also { writtenPlans += it.plan }
                })
            val operation = if (admission == Admission.RECOVERED) saved.copy(
                executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
                executionSleepCaptureAuthorityIsFrozen = true,
            ) else saved
            val orchestrator = ExportOrchestrator(health, repository)
            suspend fun export() = orchestrator.exportDates(dates, operation)
            val outcome = if (admission == Admission.UNMARKED) export() else withInteractiveRouteConsent { export() }
            assertEquals(2, outcome.successCount)
            assertEquals(days, outcome.totalCount)
            assertEquals(dates - ownerDates.toSet(), outcome.failedDateDetails.map { it.date })
            assertTrue(outcome.failedDateDetails.all { it.reason == ExportFailureReason.NO_HEALTH_DATA })
            coVerify(exactly = chunks.size) { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) }
            for (chunk in chunks) {
                coVerify(exactly = 1) {
                    provider.fetchHealthDataRange(eq(chunk), eq(saved.effectiveDataTypeSelection()), any(), any(), any(), any(), any())
                }
            }
            coVerify(exactly = if (admission == Admission.UNMARKED) 0 else 1) {
                provider.authorizeExerciseRouteConsent(eq(dates), any(), any(), any(), any())
            }
            val expectedObserved = when (admission) {
                Admission.FRESH, Admission.CROSSED -> ownerDates
                Admission.DUPLICATE, Admission.FOREIGN -> ownerDates - chunks[malformedChunk].toSet()
                Admission.UNMARKED, Admission.RECOVERED -> emptyList()
            }
            assertEquals(expectedObserved, observedDates)
            val sparseObservers = if (selection in setOf(V5BoundComparison.RICH_JSON, V5BoundComparison.RICH_PAIR))
                expectedObserved.filter { it in sparseDates } else emptyList()
            assertEquals(sparseObservers, observedSparseDates)
            assertEquals(expectedObserved.size - if (admission == Admission.CROSSED) 1 else 0, starts)
            assertEquals(expectedObserved.size, evidence.size)
            evidence.forEachIndexed { index, observation ->
                if (admission == Admission.CROSSED && index == 1) assertTrue(observation is TypeScriptDailyShadowEvidence.Skipped)
                else assertTrue((observation as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
            }
            assertEquals(nativePlans, writtenPlans)
            assertEquals(2, writtenPlans.map { it.sessionId }.toSet().size)
            assertEquals(2, writtenPlans.map { it.requestId }.toSet().size)
            for ((date, plan) in ownerDates.zip(writtenPlans)) {
                assertEquals(AndroidExportProfile.android_analytical_v5, plan.profile)
                val fixture = if (date in sparseDates) sparsePlans else plans
                val expected = fixture.getValue("$date/${selection.formatMask}").jsonArray
                assertEquals(expected.size, plan.items.size)
                for ((row, item) in expected.zip(plan.items)) {
                    val entry = row.jsonObject
                    assertEquals(entry.getValue("relative_path").jsonPrimitive.content, item.relativePath)
                    assertEquals(entry.getValue("byte_count").jsonPrimitive.content.toULong(), item.byteCount)
                    assertEquals(entry.getValue("sha256").jsonPrimitive.content, sha(item.content))
                }
            }
            val artifacts = writtenPlans.flatMap { it.items }
            assertEquals(artifacts.map { ids.getValue(it.relativePath) }, destination.outputDocumentIds)
            assertEquals(List(artifacts.size) { "wt" }, destination.outputModes)
            assertEquals(ids, destination.outputIdsByPath())
            assertArrayEquals(sentinel, destination.sentinelBytes())
            val after = destination.outputBytesByPath()
            artifacts.forEach { assertArrayEquals(it.content, after.getValue(it.relativePath)) }
            (initial.keys - artifacts.map { it.relativePath }.toSet()).forEach {
                assertArrayEquals(initial.getValue(it), after.getValue(it))
            }
        } finally {
            storeScope.coroutineContext.job.cancelAndJoin()
            controller.shutdown()
            check(storeRoot.deleteRecursively())
        }
    }

    private fun sha(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
