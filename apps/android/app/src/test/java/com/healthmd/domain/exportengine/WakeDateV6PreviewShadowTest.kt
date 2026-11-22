package com.healthmd.domain.exportengine

import com.healthmd.core.HEALTHMD_SLEEP_REGISTRY_SHA256
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.time.LocalDate
import java.time.ZoneId
import kotlin.time.Duration.Companion.hours
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class WakeDateV6PreviewShadowTest {
    @Test
    fun onlyFreshSparsePreviewComparesTheFrozenRustRequestAndReturnsNativeBytes() = runTest {
        val date = LocalDate.of(2026, 11, 1)
        val profile = AndroidExportProfile.android_sleep_v6
        val clock = AndroidCaptureContext(ZoneId.of("America/Los_Angeles"), SleepDayAttribution.MORNING_ENDS)
        val saved = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            includeMetadata = false, metricSelection = MetricSelectionState(enabledMetrics = setOf("sleep_total", "sleep_light", "steps")))
        val captured = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)
        val pin = ExportEnginePin.create(ExportEngineMode.rust, profile, clock.zoneId.id, testReadiness(),
            testRegistry(profile, HEALTHMD_SLEEP_REGISTRY_SHA256).copy(registryVersion = profile.contractVersions.registry))
        val source = HealthData(date, sleep = SleepData(totalDuration = 7.hours, lightSleep = 2.hours),
            activity = ActivityData(steps = 345))
        var fetched = source
        val health = mockk<HealthRepository>()
        coEvery { health.resolveCaptureContext(any(), any()) } returns clock
        coEvery { health.fetchHealthDataRange(any(), any(), any(), any(), any(), any(), any()) } answers {
            listOf(fetched.copy(date = firstArg<List<LocalDate>>().single()))
        }
        every { health.isBeforeFirstUnlock() } returns false
        val settingsRepository = mockk<SettingsRepository>()
        coEvery { settingsRepository.getExportFolderUri() } returns null
        val manager = mockk<FileExportManager>()
        var rustRequest: FrozenDailyAggregateExportRequest? = null
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observer = checkNotNull(QualifiedWakeDateV6PreviewShadow.observer({ request ->
            assertSame(rustRequest, request)
            assertNull(request.suppliedPin)
            assertEquals(clock, request.captureContext)
            plan(request, "candidate bytes")
        }, TypeScriptDailyShadowEvidenceSink(evidence::add)))
        val planner = AndroidDailyAggregateExportPlanner(
            nativePlanner = DailyAggregateNativePlanBuilder { error("Unexpected historical Kotlin planner") },
            policyResolver = LocalExportEnginePolicyResolver {
                ResolvedExportEnginePolicy(ExportEngineMode.rust, profile, ExportEnginePolicyTarget.ANDROID_SLEEP_V6)
            },
            rustPlanner = DailyAggregateRustPlanner { request ->
                rustRequest = request
                DailyAggregateRustPlan(pin, plan(request, "native preview"))
            },
            idSource = DailyAggregateExportIdSource { DailyAggregateExportIds(TEST_REQUEST_ID, TEST_SESSION_ID) },
            wakeDateV6PreviewShadowObserver = observer,
        )
        val repository = ExportRepositoryImpl(manager, MarkdownExporter(), JsonExporter(), CsvExporter(),
            ObsidianBasesExporter(), settingsRepository, dailyAggregatePlanner = planner)
        val orchestrator = ExportOrchestrator(health, repository)

        val preview = orchestrator.previewDates(listOf(date), saved)
        assertEquals("native preview", preview.days.single().files.single().content)
        assertFalse((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
        evidence.clear()

        assertEquals("native preview", repository.previewHealthData(source, captured).files.single().content)
        val restored = captured.copy(executionEnginePin = pin, executionEngineAuthorityIsFrozen = true)
        assertEquals("native preview", orchestrator.previewDates(listOf(date), restored).days.single().files.single().content)
        assertEquals(2, orchestrator.previewDates(listOf(date, date.minusDays(1)), saved).previewedDateCount)
        // Extra facts retained by the selected metrics, such as session bounds, fall outside the framed ABI.
        fetched = source.copy(sleep = source.sleep.copy(sessionStart = date.atStartOfDay()))
        assertEquals("native preview", orchestrator.previewDates(listOf(date), saved).days.single().files.single().content)
        assertEquals(0, evidence.size)
        verify(exactly = 0) { manager.writeFileAtRelativePath(any(), any(), any(), any()) }
        verify(exactly = 0) { manager.writeFile(any(), any(), any(), any(), any(), any()) }
    }

    private fun plan(request: FrozenDailyAggregateExportRequest, content: String) =
        ExportArtifactPlan(ExportArtifactPlan.SCHEMA, request.profile.contractVersions.artifactPlan,
            request.ids.requestId, request.ids.sessionId, request.profile,
            listOf(testArtifact(path = request.relativePath(ExportFormat.JSON), mediaType = "application/json",
                requestId = request.ids.requestId, sessionId = request.ids.sessionId, profile = request.profile,
                content = content.encodeToByteArray())))
}
