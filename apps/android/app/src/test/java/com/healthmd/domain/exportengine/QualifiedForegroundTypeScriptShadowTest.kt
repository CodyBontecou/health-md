package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.TimestampedSample
import com.healthmd.domain.model.WriteMode
import java.nio.file.Files
import java.time.ZoneId
import kotlin.time.Duration.Companion.hours
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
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

    @Test fun persistedRunningSummaryRequiresFreshOwnerAndExactProviderShape() = runBlocking {
        assumeTrue("Explicit synthetic stored-workout owner comparison only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_PROVIDER_WORKOUT") == "1")
        val root = TypeScriptDailyShadowTestSupport.root()
        val bytes = Files.readAllBytes(root.resolve(
            ".pi/rn-migration/M2/foreground-workout-owner-analysis/owner-next/read-side-runs/combined-r2-1/inputs.json"))
        assertEquals(3005, bytes.size)
        assertEquals("6835faafb88d7c22b81f9b466cf380fd12de757bc383ca56b19f444cc3d00c71", sha256Hex(bytes))
        val input = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject
        val source = Json.decodeFromString(HealthData.serializer(), input.getValue("capture_utf8").jsonPrimitive.content)
        val fresher = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val options = Json.decodeFromString(ExportSettings.serializer(), input.getValue("settings_utf8").jsonPrimitive.content)
            .copy(executionSleepCaptureContext = fresher)
        val workout = source.workouts.single()
        val identity = requireNotNull(workout.identity)
        val profile = AndroidExportProfile.android_frozen_v4
        fun frozen(health: HealthData = source, settings: ExportSettings = options) =
            FrozenDailyAggregateExportRequest.capture(health, settings, profile, ExportEngineMode.shadow, sample.ids())

        var creations = 0
        val observed = mutableListOf<FrozenDailyAggregateExportRequest>()
        val observer = requireNotNull(QualifiedForegroundTypeScriptShadow.observer(true, {
            creations++
            DailyAggregateTypeScriptCandidatePlanner { request ->
                observed += request
                native.plan(request)
            }
        }))
        val accepted = frozen()
        val incumbent = native.plan(accepted)
        observer.observe(accepted, incumbent)
        QualifiedForegroundTypeScriptShadow.withOwnerDay(source.date.minusDays(1)) {
            observer.observe(accepted, incumbent)
        }
        QualifiedForegroundTypeScriptShadow.withOwnerDay(source.date) {
            val refusedSettings = listOf(
                options.copy(includeMetadata = false),
                options.copy(exportFormats = setOf(ExportFormat.JSON)),
                options.copy(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE),
                options.copy(executionSleepCaptureContext = fresher.copy(exportProfileID = profile.publicProfileId)),
                options.copy(executionSleepCaptureContext = fresher.copy(zoneId = ZoneId.of("America/Los_Angeles"))),
            )
            for (settings in refusedSettings) observer.observe(frozen(settings = settings), incumbent)
            val refusedWorkouts = listOf(
                workout.copy(identity = null),
                workout.copy(identity = identity.copy(nativeId = null, isSynthetic = true, syntheticId = workout.id)),
                workout.copy(metadata = workout.metadata - "health_connect_id"),
                workout.copy(metadata = workout.metadata + ("data_origin_provider" to "Synthetic provider")),
                workout.copy(exactEndTime = null),
                workout.copy(exactStartTime = requireNotNull(workout.exactStartTime).copy(nano = 1)),
                workout.copy(distance = 1.0),
            )
            for (refused in refusedWorkouts) {
                observer.observe(frozen(source.copy(workouts = listOf(refused))), incumbent)
            }
            observer.observe(frozen(source.copy(activity = ActivityData(steps = 1))), incumbent)
            observer.observe(frozen(source.copy(workouts = listOf(workout, workout))), incumbent)
        }
        assertEquals(0, creations)
        assertTrue(observed.isEmpty())
        QualifiedForegroundTypeScriptShadow.withOwnerDay(source.date) { observer.observe(accepted, incumbent) }
        assertEquals(1, creations)
        assertSame(source, observed.single().data)
        assertEquals(fresher.copy(exportProfileID = profile.publicProfileId), observed.single().captureContext)
    }

    @Test fun mixedBodySummaryRequiresFreshOwnerAndExactNumericShape() = runBlocking {
        val mixed = TypeScriptDailyShadowTestSupport.cases().single { it.id == "steps-body-bmi" }
        val data = mixed.data()
        val original = mixed.settings()
        val fresh = requireNotNull(original.executionSleepCaptureContext).copy(exportProfileID = null)
        val settings = original.copy(executionSleepCaptureContext = fresh)
        val profile = AndroidExportProfile.android_frozen_v4
        fun frozen(record: HealthData = data, options: ExportSettings = settings) =
            FrozenDailyAggregateExportRequest.capture(record, options, profile, ExportEngineMode.shadow, mixed.ids())
        var candidates = 0
        val observed = mutableListOf<FrozenDailyAggregateExportRequest>()
        val observer = requireNotNull(QualifiedForegroundTypeScriptShadow.observer(true, {
            candidates++
            DailyAggregateTypeScriptCandidatePlanner { request ->
                observed += request
                native.plan(request)
            }
        }))
        val admitted = frozen()
        val incumbent = native.plan(admitted)
        observer.observe(admitted, incumbent)
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date.minusDays(1)) {
            observer.observe(admitted, incumbent)
        }
        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) {
            val refusedSettings = listOf(
                original,
                settings.copy(includeMetadata = false),
                settings.copy(exportFormats = setOf(ExportFormat.JSON)),
                settings.copy(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE),
                settings.copy(executionSleepCaptureContext = fresh.copy(zoneId = ZoneId.of("America/Los_Angeles"))),
            )
            for (refused in refusedSettings) observer.observe(frozen(options = refused), incumbent)
            val refusedBodies = listOf(
                data.body.copy(weight = null),
                data.body.copy(height = null),
                data.body.copy(bmi = null),
                data.body.copy(bmi = Math.nextUp(requireNotNull(data.body.bmi))),
                data.body.copy(bmi = Double.NaN),
                data.body.copy(weight = Double.POSITIVE_INFINITY),
                data.body.copy(height = 1.81),
                data.body.copy(weight = 80.5),
                data.body.copy(weight = 50.0, height = 2.0, bmi = 12.5),
                data.body.copy(height = -0.0),
                data.body.copy(bodyFatPercentage = 0.2),
                data.body.copy(weightSamples = listOf(TimestampedSample(data.date.atStartOfDay(), 81.0))),
            )
            for (refused in refusedBodies) observer.observe(frozen(data.copy(body = refused)), incumbent)
            observer.observe(frozen(data.copy(activity = ActivityData(steps = -1))), incumbent)
            observer.observe(frozen(data.copy(sleep = SleepData(totalDuration = 1.hours))), incumbent)
        }
        assertEquals(0, candidates)
        assertTrue(observed.isEmpty())

        QualifiedForegroundTypeScriptShadow.withOwnerDay(data.date) { observer.observe(admitted, incumbent) }
        assertSame(data, observed.single().data)
        assertEquals(fresh.copy(exportProfileID = profile.publicProfileId), observed.single().captureContext)
        val other = data.copy(activity = ActivityData(steps = 42),
            body = data.body.copy(weight = 72.0, height = 2.0, bmi = 18.0))
        val alternate = frozen(other)
        QualifiedForegroundTypeScriptShadow.withOwnerDay(other.date) {
            observer.observe(alternate, native.plan(alternate))
        }
        assertEquals(2, candidates)
        assertSame(other, observed.last().data)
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
