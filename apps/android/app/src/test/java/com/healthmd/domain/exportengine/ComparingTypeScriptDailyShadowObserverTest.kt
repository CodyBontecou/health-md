package com.healthmd.domain.exportengine

import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.CompatibilitySchemaProfile
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.*
import org.junit.Test

class ComparingTypeScriptDailyShadowObserverTest {
    private val day = HealthData(date = LocalDate.of(2026, 3, 15))
    private val ids = DailyAggregateExportIds(TEST_REQUEST_ID, TEST_SESSION_ID)
    private fun settings() = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
        writeMode = WriteMode.OVERWRITE, executionSleepCaptureContext = AndroidCaptureContext(
            ZoneId.of("America/Los_Angeles"), SleepDayAttribution.NIGHT_BEGINS,
            AndroidExportProfile.android_frozen_v4.publicProfileId))
    private fun request(settings: ExportSettings = settings(), profile: AndroidExportProfile = AndroidExportProfile.android_frozen_v4) =
        FrozenDailyAggregateExportRequest.capture(day, settings, profile, ExportEngineMode.rust, ids)
    private fun plan(request: FrozenDailyAggregateExportRequest, content: String = "synthetic"): ExportArtifactPlan = ExportArtifactPlan(
        schema = ExportArtifactPlan.SCHEMA, artifactPlanVersion = request.profile.contractVersions.artifactPlan,
        requestId = request.ids.requestId, sessionId = request.ids.sessionId, profile = request.profile,
        items = request.formats.map { format -> testArtifact(path = request.relativePath(format),
            mediaType = when (format) { ExportFormat.JSON -> "application/json"; ExportFormat.CSV -> "text/csv; charset=utf-8"; else -> "text/markdown; charset=utf-8" },
            requestId = request.ids.requestId, sessionId = request.ids.sessionId, profile = request.profile,
            content = content.encodeToByteArray()) })
    private fun policy(mode: ExportEngineMode) = LocalExportEnginePolicyResolver { profile ->
        ResolvedExportEnginePolicy(mode, profile, when (profile) {
            AndroidExportProfile.android_frozen_v4 -> ExportEnginePolicyTarget.ANDROID_FROZEN_V4
            AndroidExportProfile.android_analytical_v5 -> ExportEnginePolicyTarget.ANDROID_ANALYTICAL_V5
            AndroidExportProfile.android_sleep_v6 -> ExportEnginePolicyTarget.ANDROID_SLEEP_V6
        }) }

    @Test fun sameCapturedRequestAndChosenIncumbentObservedOnceForRustAndBothShadowOutcomes() = runTest {
        for ((mode, failRust) in listOf(ExportEngineMode.rust to false, ExportEngineMode.shadow to false, ExportEngineMode.shadow to true)) {
            var captureCount = 0; var nativeCount = 0; var rustCount = 0; var tsCount = 0; var observerCount = 0
            var frozen: FrozenDailyAggregateExportRequest? = null; var chosen: ExportArtifactPlan? = null
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
            val comparing = ComparingTypeScriptDailyShadowObserver(DailyAggregateTypeScriptCandidatePlanner { request ->
                tsCount++; assertSame(frozen, request); assertSame(day, request.data); plan(request, "candidate differs")
            }, TypeScriptDailyShadowEvidenceSink(evidence::add))
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder { request -> nativeCount++; frozen = request; plan(request, "native").also { chosen = it } },
                policyResolver = policy(mode), rustPlanner = DailyAggregateRustPlanner { request ->
                    rustCount++; if (frozen != null) assertSame(frozen, request) else frozen = request
                    if (failRust) error("private rust sentinel")
                    DailyAggregateRustPlan(testPin(mode), plan(request, "rust").also { if (mode == ExportEngineMode.rust) chosen = it })
                }, idSource = DailyAggregateExportIdSource { captureCount++; ids },
                typeScriptShadowObserver = DailyAggregateTypeScriptShadowObserver { request, incumbent ->
                    observerCount++; assertSame(frozen, request); assertSame(chosen, incumbent); comparing.observe(request, incumbent)
                })
            val result = planner.plan(day, settings()) as LocalDailyAggregatePlanningResult.Planned
            assertSame(chosen, result.plan); assertEquals(mode, result.mode); assertEquals(listOf(ExportFormat.JSON), result.formats)
            assertEquals(1, captureCount); assertEquals(if (mode == ExportEngineMode.shadow) 1 else 0, nativeCount)
            assertEquals(1, rustCount); assertEquals(1, tsCount); assertEquals(1, observerCount)
            val compared = evidence.single() as TypeScriptDailyShadowEvidence.Compared
            assertFalse(compared.comparison.matches); assertEquals(TYPESCRIPT_DAILY_SHADOW_CANDIDATE, compared.candidateId)
            assertFalse(compared.toString().contains("candidate differs")); assertFalse(compared.toString().contains(TEST_REQUEST_ID))
            assertFalse(compared.toString().contains(frozen!!.relativePath(ExportFormat.JSON)))
        }
    }

    @Test fun candidateAndDiagnosticFaultsCannotReplaceOrFailTheChosenPlan() = runTest {
        val failures = listOf<Throwable>(IllegalStateException("private candidate sentinel"), CancellationException("fake active cancellation"),
            TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE))
        for (failure in failures) {
            val evidence = mutableListOf<TypeScriptDailyShadowEvidence>(); var chosen: ExportArtifactPlan? = null
            val observer = ComparingTypeScriptDailyShadowObserver(DailyAggregateTypeScriptCandidatePlanner { throw failure },
                TypeScriptDailyShadowEvidenceSink { evidence += it; throw CancellationException("private diagnostic sentinel") })
            val planner = AndroidDailyAggregateExportPlanner(DailyAggregateNativePlanBuilder { error("unexpected native") },
                policyResolver = policy(ExportEngineMode.rust), rustPlanner = DailyAggregateRustPlanner {
                    DailyAggregateRustPlan(testPin(ExportEngineMode.rust), plan(it).also { value -> chosen = value })
                }, idSource = DailyAggregateExportIdSource { ids }, typeScriptShadowObserver = observer)
            val result = planner.plan(day, settings()) as LocalDailyAggregatePlanningResult.Planned
            assertSame(chosen, result.plan); assertTrue(currentCoroutineContext().isActive)
            val failed = evidence.single() as TypeScriptDailyShadowEvidence.Failed
            assertEquals(if (failure is TypeScriptDailyShadowException) failure.reason else TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE, failed.reason)
            assertFalse(failed.toString().contains("private")); assertFalse(failed.toString().contains(TEST_SESSION_ID))
        }
        val req = request(); val incumbent = plan(req)
        // The hook also isolates arbitrary observers, not only the supplied comparing implementation.
        val planner = AndroidDailyAggregateExportPlanner(DailyAggregateNativePlanBuilder { error("unexpected native") },
            policyResolver = policy(ExportEngineMode.rust), rustPlanner = DailyAggregateRustPlanner { DailyAggregateRustPlan(testPin(ExportEngineMode.rust), incumbent) },
            idSource = DailyAggregateExportIdSource { ids }, typeScriptShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ -> throw CancellationException("synthetic observer") })
        assertSame(incumbent, (planner.plan(day, settings()) as LocalDailyAggregatePlanningResult.Planned).plan)
    }

    @Test fun exactCandidateMatchAndFixedScopeFailureEmitHealthFreeEvidence() = runTest {
        val req = request(); val incumbent = plan(req); var calls = 0
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        ComparingTypeScriptDailyShadowObserver(DailyAggregateTypeScriptCandidatePlanner { calls++; assertSame(req, it); incumbent },
            TypeScriptDailyShadowEvidenceSink(evidence::add)).observe(req, incumbent)
        assertEquals(1, calls); assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
    }

    @Test fun unsupportedScopeAndOldPinsSkipCandidateWithoutReinterpretingAuthority() = runTest {
        var candidates = 0; val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observer = ComparingTypeScriptDailyShadowObserver(DailyAggregateTypeScriptCandidatePlanner { candidates++; error("must not execute") },
            TypeScriptDailyShadowEvidenceSink(evidence::add))
        val analytical = settings().copy(executionSleepCaptureContext = settings().executionSleepCaptureContext!!.copy(exportProfileID = AndroidExportProfile.android_analytical_v5.publicProfileId),
            formatCustomization = settings().formatCustomization.copy(compatibilitySchemaProfile = CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5))
        val successor = settings().copy(executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("America/Los_Angeles"), SleepDayAttribution.MORNING_ENDS,
            AndroidExportProfile.android_sleep_v6.publicProfileId))
        val inputs = listOf(request(settings().copy(executionSleepCaptureContext = null)),
            request(settings().copy(executionSleepCaptureContext = settings().executionSleepCaptureContext!!.copy(exportProfileID = null))),
            request(settings().copy(executionEnginePin = testPin(ExportEngineMode.rust))),
            request(settings().copy(includeGranularData = true)), request(analytical, AndroidExportProfile.android_analytical_v5),
            request(successor, AndroidExportProfile.android_sleep_v6))
        for (req in inputs) observer.observe(req, plan(req))
        assertEquals(0, candidates); assertEquals(inputs.size, evidence.size)
        assertTrue(evidence.all { it is TypeScriptDailyShadowEvidence.Skipped })
        val scopeObserver = ComparingTypeScriptDailyShadowObserver(DailyAggregateTypeScriptCandidatePlanner {
            throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
        }, TypeScriptDailyShadowEvidenceSink(evidence::add))
        val admitted = request(); scopeObserver.observe(admitted, plan(admitted)); assertTrue(evidence.last() is TypeScriptDailyShadowEvidence.Skipped)
    }

    @Test fun legacyUnsupportedAndFailedIncumbentsNeverInvokeObserver() = runTest {
        var observations = 0
        data class Route(val mode: ExportEngineMode, val failNative: Boolean = false, val failRust: Boolean = false, val append: Boolean = false)
        for ((mode, failNative, failRust, append) in listOf(Route(ExportEngineMode.legacy), Route(ExportEngineMode.rust, failRust = true),
            Route(ExportEngineMode.shadow, failNative = true), Route(ExportEngineMode.shadow, append = true))) {
            val planner = AndroidDailyAggregateExportPlanner(DailyAggregateNativePlanBuilder { if (failNative) error("native failure") else plan(it) },
                policyResolver = policy(mode), rustPlanner = DailyAggregateRustPlanner { if (failRust) error("rust failure") else DailyAggregateRustPlan(testPin(mode), plan(it)) },
                idSource = DailyAggregateExportIdSource { ids }, typeScriptShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ -> observations++ })
            val result = planner.plan(day, settings().copy(writeMode = if (append) WriteMode.APPEND else WriteMode.OVERWRITE))
            assertFalse(result is LocalDailyAggregatePlanningResult.Planned)
        }
        assertEquals(0, observations)
    }

    @Test fun realParentCancellationAndVmFatalPropagateAcrossObserverAndDiagnosticBoundaries() = runTest {
        val req = request(); val incumbent = plan(req)
        val parent = Job()
        try {
            withContext(parent) {
                ComparingTypeScriptDailyShadowObserver(DailyAggregateTypeScriptCandidatePlanner {
                    parent.cancel(CancellationException("parent cancelled")); throw CancellationException("candidate observes cancellation")
                }).observe(req, incumbent)
            }
            fail("expected parent cancellation")
        } catch (_: CancellationException) { assertTrue(parent.isCancelled) }
        val hookParent = Job()
        val hook = AndroidDailyAggregateExportPlanner(DailyAggregateNativePlanBuilder { error("unexpected native") },
            policyResolver = policy(ExportEngineMode.rust), rustPlanner = DailyAggregateRustPlanner { DailyAggregateRustPlan(testPin(ExportEngineMode.rust), incumbent) },
            idSource = DailyAggregateExportIdSource { ids }, typeScriptShadowObserver = DailyAggregateTypeScriptShadowObserver { _, _ ->
                hookParent.cancel(CancellationException("real parent cancellation"))
                throw CancellationException("observer observes cancellation")
            })
        try { withContext(hookParent) { hook.plan(day, settings()) }; fail("expected hook parent cancellation") }
        catch (_: CancellationException) { assertTrue(hookParent.isCancelled) }
        // withContext creates a child job: cancelling that child must propagate from observe,
        // while the explicitly supplied parent remains active. This differs from a thrown
        // CancellationException in an otherwise active coroutine (covered above).
        val childParent = Job()
        try {
            withContext(childParent) {
                ComparingTypeScriptDailyShadowObserver(DailyAggregateTypeScriptCandidatePlanner {
                    currentCoroutineContext().cancel(CancellationException("child cancelled"))
                    throw CancellationException("candidate observes child cancellation")
                }).observe(req, incumbent)
            }
            fail("expected child cancellation")
        } catch (_: CancellationException) { assertFalse(childParent.isCancelled) }
        finally { childParent.complete() }
        val fatal = object : VirtualMachineError("synthetic fatal") {}
        for (diagnostic in listOf(false, true)) {
            val observer = ComparingTypeScriptDailyShadowObserver(DailyAggregateTypeScriptCandidatePlanner { if (!diagnostic) throw fatal else incumbent },
                TypeScriptDailyShadowEvidenceSink { throw fatal })
            try { observer.observe(req, incumbent); fail("expected fatal") } catch (error: VirtualMachineError) { assertSame(fatal, error) }
        }
    }
}
