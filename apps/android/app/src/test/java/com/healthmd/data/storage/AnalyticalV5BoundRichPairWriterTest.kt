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
import com.healthmd.domain.exportengine.ExportArtifactPlanComparator
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePin
import com.healthmd.domain.exportengine.ExportRenderInput
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.NativeTypeScriptSparseV5FramedPlanner
import com.healthmd.domain.exportengine.NativeTypeScriptV5BoundPlanner
import com.healthmd.domain.exportengine.QualifiedForegroundV5BoundShadow
import com.healthmd.domain.exportengine.RustExportEngine
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidence
import com.healthmd.domain.exportengine.TypeScriptDailyShadowEvidenceSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowProcessHost
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.V5BoundComparison
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import com.healthmd.export.ExportSignatureFixtures
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.spyk
import java.nio.file.Files
import java.nio.file.Path
import java.util.Base64
import java.util.TimeZone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class AnalyticalV5BoundRichPairWriterTest {
    private enum class Case { MARKED, UNMARKED, PINNED, CROSSED_INPUT }

    @Test fun richPairUsesTheSameJniSnapshotsBeforeTheNativeWriter() = verifyScope(V5BoundComparison.RICH_PAIR)

    @Test fun richJsonUsesTheSameJniSnapshotsBeforeTheNativeWriter() = verifyScope(V5BoundComparison.RICH_JSON)

    private fun verifyScope(scope: V5BoundComparison): Unit = runBlocking {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue("Configured debug v5 shadow and host JNI are required",
            NativeTypeScriptSparseV5FramedPlanner.isEnabled() && library != null && Files.isRegularFile(Path.of(library)))
        val property = "uniffi.component.healthmd_core_uniffi.libraryOverride"
        val previous = System.getProperty(property)
        val previousZone = TimeZone.getDefault()
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
            System.setProperty(property, requireNotNull(library))
            for (case in Case.entries) verifyWriter(scope, case)
        } finally {
            TimeZone.setDefault(previousZone)
            if (previous == null) System.clearProperty(property) else System.setProperty(property, previous)
        }
    }

    private suspend fun verifyWriter(expectedScope: V5BoundComparison, case: Case) {
        val context = ApplicationProvider.getApplicationContext<Application>()
        val storeRoot = Files.createTempDirectory("healthmd-rich-pair-settings-").toFile()
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        val controller = ForegroundOwnedDocumentsProvider.create(fourFormats = true)
        try {
            val destination = controller.get()
            val originalBytes = destination.outputBytesByPath()
            val originalIds = destination.outputIdsByPath()
            val sentinel = destination.sentinelBytes()

            val settings = ExportSettings(exportFormat = ExportFormat.JSON,
                exportFormats = expectedScope.formats.toSet(),
                formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL))
            val store = PreferenceDataStoreFactory.create(scope = storeScope) { storeRoot.resolve("export.preferences_pb") }
            val repositorySettings = SettingsRepositoryImpl(store, context)
            repositorySettings.saveExportFolderUri(ForegroundOwnedDocumentsProvider.TREE_URI)
            repositorySettings.setSleepDayAttribution(SleepDayAttribution.NIGHT_BEGINS)
            repositorySettings.updateExportSettings(settings)

            val data = ExportSignatureFixtures.syntheticDay
            val provider = mockk<HealthConnectDataProvider>()
            every { provider.providerId } returns "health_connect"
            every { provider.isBeforeFirstUnlock() } returns false
            coEvery { provider.authorizeExerciseRouteConsent(any(), any(), any(), any(), any()) } returns Unit
            coEvery { provider.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } returns listOf(data)
            val health = HealthRepositoryImpl(HealthProviderRegistry(provider), repositorySettings)

            val core = HealthMdCoreService()
            val profile = AndroidExportProfile.android_analytical_v5
            val pin = if (case == Case.PINNED) ExportEnginePin.create(ExportEngineMode.shadow, profile, "UTC",
                core.checkReadiness(), core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry))
            else null
            val offers = mutableListOf<ExportRenderInput>()
            val engine = spyk(RustExportEngine(core))
            every { engine.render(any<ExportRenderInput>(), any(), any()) } answers {
                offers += firstArg<ExportRenderInput>()
                callOriginal()
            }
            val retained = HealthMdRustDailyAggregatePlanner(coreService = core, rustEngine = engine)
            val native = TypeScriptDailyShadowTestSupport.nativePlanner()
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val selections = mutableListOf<LocalDailyAggregatePlanningResult.Planned>()
            val nativePlans = mutableListOf<com.healthmd.domain.exportengine.ExportArtifactPlan>()
            var hostStarts = 0
            val observer = requireNotNull(QualifiedForegroundV5BoundShadow.observer(
                TypeScriptDailyShadowEvidenceSink(evidence::add),
            ) { scope, request, input ->
                assertEquals(expectedScope, scope)
                assertSame(offers.single(), input)
                if (scope == V5BoundComparison.RICH_JSON) {
                    assertEquals(listOf(1209, 72_556, 41_564),
                        listOf(input.configurationBytes().size, input.renderBatches().single().size, input.semanticResultBytes().size))
                }
                assertTrue(destination.outputModes.isEmpty())
                NativeTypeScriptV5BoundPlanner(scope) {
                    hostStarts++
                    val host = TypeScriptDailyShadowProcessHost(boundScope = scope)
                    object : TypeScriptDailyShadowHostClient by host {
                        override fun execute(controlJSON: String, chunkBase64: String): String {
                            if (case != Case.CROSSED_INPUT || controlJSON != """{"version":1,"op":"${scope.upload}","index":2}""") {
                                return host.execute(controlJSON, chunkBase64)
                            }
                            val crossed = Base64.getDecoder().decode(chunkBase64)
                            crossed[8] = (crossed[8].toInt() xor 1).toByte()
                            return host.execute(controlJSON, Base64.getEncoder().encodeToString(crossed))
                        }
                    }
                }.plan(request, input)
            })
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = { native.plan(it).also(nativePlans::add) },
                rustPlanner = { request ->
                    retained.plan(request).also {
                        assertTrue(ExportArtifactPlanComparator().compare(nativePlans.single(), it.plan).matches)
                        if (case == Case.UNMARKED || case == Case.PINNED) assertEquals(null, it.v5BoundComparisonInput)
                        else assertSame(offers.single(), it.v5BoundComparisonInput)
                    }
                },
                foregroundV5BoundShadowObserver = observer,
            )
            val repository = ExportRepositoryImpl(FileExportManager(context), MarkdownExporter(), JsonExporter(),
                CsvExporter(), ObsidianBasesExporter(), repositorySettings,
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { captured, saved ->
                    (planner.plan(captured, saved) as LocalDailyAggregatePlanningResult.Planned).also(selections::add)
                })
            val orchestrator = ExportOrchestrator(health, repository)
            val operation = if (pin == null) settings else settings.copy(
                executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
            suspend fun export() = orchestrator.exportDates(listOf(data.date), operation)
            assertTrue((if (case == Case.UNMARKED) export() else withInteractiveRouteConsent { export() }).isFullSuccess)
            val pair = nativePlans.single()
            assertSame(pair, selections.single().plan)
            val expectedCounts = listOf(13_635uL, 11_678uL).take(expectedScope.formats.size)
            val expectedDigests = listOf(
                "6906032643a6f4c681b9177dc962ea5741fd065a1ebc24d131f221cc9a14ff7a",
                "89705e25a38b3122a0c5a578b7658b20d4027a153a8fd7485a40c7b65122513b",
            ).take(expectedScope.formats.size)
            assertEquals(expectedCounts, pair.items.map { it.byteCount })
            assertEquals(expectedDigests, pair.items.map { it.sha256 })
            assertEquals(List(expectedScope.formats.size) { "wt" }, destination.outputModes)
            assertEquals(pair.items.map { originalIds.getValue(it.relativePath) }, destination.outputDocumentIds)
            assertEquals(originalIds, destination.outputIdsByPath())
            assertArrayEquals(sentinel, destination.sentinelBytes())
            val after = destination.outputBytesByPath()
            pair.items.forEach { assertArrayEquals(it.content, after.getValue(it.relativePath)) }
            val paths = pair.items.map { it.relativePath }.toSet()
            (originalBytes.keys - paths).forEach { assertArrayEquals(originalBytes.getValue(it), after.getValue(it)) }
            assertEquals(if (case in setOf(Case.MARKED, Case.CROSSED_INPUT)) 1 else 0, hostStarts)
            when (case) {
                Case.MARKED -> assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
                Case.CROSSED_INPUT -> assertTrue(evidence.single() is TypeScriptDailyShadowEvidence.Failed)
                Case.UNMARKED, Case.PINNED -> assertFalse(evidence.isNotEmpty())
            }
        } finally {
            storeScope.coroutineContext.job.cancelAndJoin()
            controller.shutdown()
            check(storeRoot.deleteRecursively())
        }
    }
}
