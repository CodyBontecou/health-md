package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.TimestampedSample
import com.healthmd.domain.model.WriteMode
import java.time.ZoneId
import kotlin.time.Duration.Companion.hours
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class QualifiedForegroundTypeScriptShadowTest {
    private val sample by lazy { TypeScriptDailyShadowTestSupport.cases().single { it.id == "steps-only" } }
    private val settings: ExportSettings get() = sample.settings().copy(exportFormats = setOf(ExportFormat.JSON))
    private val data: HealthData get() = sample.data()
    private val native = TypeScriptDailyShadowTestSupport.nativePlanner()

    @Test fun buildQualifierIsExact() {
        assertTrue(QualifiedForegroundTypeScriptShadow.isQualifiedBuild(true, "debug", "shadow"))
        assertFalse(QualifiedForegroundTypeScriptShadow.isQualifiedBuild(false, "release", "shadow"))
        assertFalse(QualifiedForegroundTypeScriptShadow.isQualifiedBuild(true, "e2e", "shadow"))
        for (mode in listOf("legacy", "rust", "SHADOW", "shadow ", "")) {
            assertFalse(QualifiedForegroundTypeScriptShadow.isQualifiedBuild(true, "debug", mode))
        }
        assertNull(QualifiedForegroundTypeScriptShadow.observer(enabled = false, candidate = {
            throw AssertionError("Unqualified build constructed a candidate")
        }))
    }

    @Test fun deniedRequestsDoNotConstructACandidateOrReadRegistryOrAllocateHost() = runBlocking {
        var candidates = 0
        var registryReads = 0
        var hosts = 0
        val observer = requireNotNull(QualifiedForegroundTypeScriptShadow.observer(true, candidate = {
            candidates++
            NativeTypeScriptDailyShadowPlanner(
                registryProvider = { registryReads++; error("No registry expected") },
                hostFactory = { hosts++; error("No host expected") },
            )
        }))
        val incumbent = native.plan(FrozenDailyAggregateExportRequest.capture(
            data, settings, AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, sample.ids(),
        ))
        suspend fun observe(s: ExportSettings = settings, input: HealthData = data,
            mode: ExportEngineMode = ExportEngineMode.shadow) {
            val request = FrozenDailyAggregateExportRequest.capture(
                input, s, AndroidExportProfile.android_frozen_v4, mode, sample.ids(),
            )
            observer.observe(request, incumbent)
        }
        observe()
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date.minusDays(1)) { observe() }
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) {
            observe(mode = ExportEngineMode.rust)
            observe(settings.copy(executionEnginePin = utcShadowPin()))
            observe(settings.copy(executionSleepCaptureAuthorityIsFrozen = false, executionSleepCaptureContext = null))
            observe(settings.copy(executionSleepCaptureContext =
                requireNotNull(settings.executionSleepCaptureContext).copy(zoneId = ZoneId.of("Europe/Berlin"))))
            observe(settings.copy(includeGranularData = true))
            observe(settings.copy(includeMetadata = false))
            observe(settings.copy(exportFormats = setOf(ExportFormat.CSV)))
            observe(settings.copy(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE))
            observe(sample.settings().copy(
                folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE, includeMetadata = false,
            ))
            observe(sample.settings().copy(folderStructure = "2026/Week 11"))
            observe(sample.settings().copy(filenameFormat = "custom-{date}"))
            observe(sample.settings().copy(subfolder = "other"))
            observe(sample.settings().copy(exportFormats = setOf(ExportFormat.JSON, ExportFormat.MARKDOWN)))
            val full = sample.settings()
            observe(full.copy(metricSelection = full.metricSelection.copy(nativeDetailMetricIds = setOf("steps"))))
            observe(input = HealthData(data.date, activity = ActivityData(steps = -1)))
        }
        assertEquals(0, candidates)
        assertEquals(0, registryReads)
        assertEquals(0, hosts)
    }

    @Test fun admitsCanonicalFourFormatStepsWithEitherMetadataSetting() = runBlocking {
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observedMetadata = mutableListOf<Boolean>()
        val observer = requireNotNull(QualifiedForegroundTypeScriptShadow.observer(true, {
            DailyAggregateTypeScriptCandidatePlanner { request ->
                observedMetadata += request.includeMetadata
                native.plan(request)
            }
        }) { evidence += it })
        for (metadata in listOf(true, false)) {
            val request = FrozenDailyAggregateExportRequest.capture(
                data, sample.settings().copy(includeMetadata = metadata),
                AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, sample.ids(),
            )
            val incumbent = native.plan(request)
            observer.observe(request, incumbent)
            assertEquals(if (metadata) 0 else 1, observedMetadata.size)
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { observer.observe(request, incumbent) }
        }
        assertEquals(listOf(true, false), observedMetadata)
        assertEquals(2, evidence.size)
        assertTrue(evidence.all { (it as TypeScriptDailyShadowEvidence.Compared).comparison.matches })
    }

    @Test fun admitsExactSavedIsoWeekPresetUsingOwnedArtifactPaths() = runBlocking {
        val isoWeek = sample.settings().copy(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE)
        val request = FrozenDailyAggregateExportRequest.capture(
            data, isoWeek, AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, sample.ids(),
        )
        val incumbent = native.plan(request)
        assertEquals("health/2026/Week 11", request.aggregateSubfolder)
        val observed = mutableListOf<FrozenDailyAggregateExportRequest>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observer = requireNotNull(QualifiedForegroundTypeScriptShadow.observer(true, {
            DailyAggregateTypeScriptCandidatePlanner { candidate ->
                observed += candidate
                native.plan(candidate)
            }
        }) { evidence += it })
        observer.observe(request, incumbent)
        assertTrue(observed.isEmpty())
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { observer.observe(request, incumbent) }
        assertEquals(request.formats.map(request::relativePath),
            observed.single().let { accepted -> accepted.formats.map(accepted::relativePath) })
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
    }

    @Test fun losAngelesAdmitsOnlyOneOwnedUntimedFourFormatDay() = runBlocking {
        val zone = ZoneId.of("America/Los_Angeles")
        val capture = requireNotNull(sample.settings().executionSleepCaptureContext)
            .copy(zoneId = zone, exportProfileID = null)
        val four = sample.settings().copy(executionSleepCaptureContext = capture)
        var candidates = 0
        val observed = mutableListOf<FrozenDailyAggregateExportRequest>()
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        val observer = requireNotNull(QualifiedForegroundTypeScriptShadow.observer(true, {
            candidates++
            DailyAggregateTypeScriptCandidatePlanner { request ->
                observed += request
                native.plan(request)
            }
        }) { evidence += it })
        fun frozen(settings: ExportSettings = four, input: HealthData = data) =
            FrozenDailyAggregateExportRequest.capture(
                input, settings, AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, sample.ids(),
            )
        suspend fun observe(request: FrozenDailyAggregateExportRequest) {
            observer.observe(request, native.plan(request))
        }
        val request = frozen()
        observe(request)
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date.minusDays(1)) { observe(request) }
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) {
            observe(frozen(four.copy(executionSleepCaptureContext = capture.copy(zoneId = ZoneId.of("US/Pacific")))))
            observe(frozen(four.copy(exportFormats = setOf(ExportFormat.JSON))))
            observe(frozen(four.copy(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE)))
            observe(frozen(four.copy(includeMetadata = false)))
            observe(frozen(four.copy(includeGranularData = true)))
            observe(frozen(four.copy(executionEnginePin = utcShadowPin().copy(ianaTimeZone = zone.id))))
            observe(frozen(input = data.copy(sleep = SleepData(totalDuration = 1.hours))))
            val timed = TimestampedSample(data.date.atStartOfDay(), 1.0)
            observe(frozen(input = data.copy(activity = data.activity.copy(stepSamples = listOf(timed)))))
        }
        assertEquals(0, candidates)
        assertTrue(observed.isEmpty())
        assertTrue(evidence.isEmpty())

        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { observe(request) }
        assertEquals(1, candidates)
        val accepted = observed.single()
        assertSame(request.data, accepted.data)
        assertEquals(capture.copy(exportProfileID = AndroidExportProfile.android_frozen_v4.publicProfileId),
            accepted.captureContext)
        assertTrue((evidence.single() as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
    }

    @Test fun admittedObserverFailuresAndMismatchesPreserveTheNativePlan() = runBlocking {
        val evidence = mutableListOf<TypeScriptDailyShadowEvidence>()
        for (candidate in listOf<DailyAggregateTypeScriptCandidatePlanner>(
            DailyAggregateTypeScriptCandidatePlanner {
                throw TypeScriptDailyShadowException(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
            },
            DailyAggregateTypeScriptCandidatePlanner {
                throw CancellationException("observer-only synthetic cancellation")
            },
            DailyAggregateTypeScriptCandidatePlanner { request ->
                native.plan(FrozenDailyAggregateExportRequest.capture(
                    HealthData(data.date, activity = ActivityData(steps = 777)),
                    settings, request.profile, request.mode, request.ids,
                ))
            },
        )) {
            val observer = QualifiedForegroundTypeScriptShadow.observer(true, { candidate }) { evidence += it }
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { plan(observer) }
        }
        assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE,
            (evidence[0] as TypeScriptDailyShadowEvidence.Failed).reason)
        assertEquals(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE,
            (evidence[1] as TypeScriptDailyShadowEvidence.Failed).reason)
        assertFalse((evidence[2] as TypeScriptDailyShadowEvidence.Compared).comparison.matches)
    }

    @Test fun appendUsesLegacyAndNeverConstructsACandidate() = runBlocking {
        val observer = QualifiedForegroundTypeScriptShadow.observer(true, candidate = {
            throw AssertionError("Append constructed a candidate")
        })
        val actual = QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) {
            planner(observer) { error("Append entered native planning") }.plan(data, settings.copy(writeMode = WriteMode.APPEND))
        }
        assertSame(LocalDailyAggregatePlanningResult.Legacy, actual)
    }

    @Test fun actualParentCancellationAndFatalErrorPreventPlanReturn() = runBlocking {
        val parent = Job()
        var entered = false
        val aborting = QualifiedForegroundTypeScriptShadow.observer(true, candidate = {
            DailyAggregateTypeScriptCandidatePlanner { request ->
                entered = true
                parent.cancel()
                currentCoroutineContext().ensureActive()
                native.plan(request)
            }
        })
        try {
            withContext(parent) {
                QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { plan(aborting) }
            }
            throw AssertionError("Parent cancellation was swallowed")
        } catch (_: CancellationException) {
            assertTrue(entered)
        }
        val fatal = object : VirtualMachineError("synthetic fatal") { }
        val failing = QualifiedForegroundTypeScriptShadow.observer(true, candidate = {
            DailyAggregateTypeScriptCandidatePlanner { throw fatal }
        })
        try {
            QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { plan(failing) }
            throw AssertionError("Fatal failure was swallowed")
        } catch (actual: VirtualMachineError) {
            assertSame(fatal, actual)
        }
    }

    private suspend fun plan(observer: DailyAggregateTypeScriptShadowObserver?): ExportArtifactPlan {
        lateinit var incumbent: ExportArtifactPlan
        val result = planner(observer) { request -> native.plan(request).also { incumbent = it } }.plan(data, settings)
        assertSame(incumbent, (result as LocalDailyAggregatePlanningResult.Planned).plan)
        return incumbent
    }

    private fun planner(observer: DailyAggregateTypeScriptShadowObserver?,
        buildNative: DailyAggregateNativePlanBuilder): AndroidDailyAggregateExportPlanner =
        AndroidDailyAggregateExportPlanner(
            nativePlanner = buildNative,
            policyResolver = { profile ->
                ResolvedExportEnginePolicy(ExportEngineMode.shadow, profile, ExportEnginePolicyTarget.ANDROID_FROZEN_V4)
            },
            rustPlanner = { request -> DailyAggregateRustPlan(utcShadowPin(), native.plan(request)) },
            idSource = sample::ids,
            typeScriptShadowObserver = observer,
        )

    private fun utcShadowPin(): ExportEnginePin = testPin(ExportEngineMode.shadow).copy(ianaTimeZone = "UTC")
}
