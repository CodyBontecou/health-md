package com.healthmd.domain.exportengine

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.BasalMetabolicRateRecord
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.BodyWaterMassRecord
import androidx.health.connect.client.records.BoneMassRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ElevationGainedRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.FloorsClimbedRecord
import androidx.health.connect.client.records.HeightRecord
import androidx.health.connect.client.records.LeanBodyMassRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.WheelchairPushesRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.response.ReadRecordsResponse
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.health.connect.client.units.Length
import androidx.health.connect.client.units.Mass
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.domain.repository.forCaptureOperation
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.LocalDate
import java.time.Period
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Base64
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

class ForegroundProviderMixedBodyNativeCaptureTest {
    @Test
    fun captureFrozenMixedStepsWeightHeightAndBmiThroughNativeProvider(): Unit = runBlocking {
        assumeTrue("Explicit synthetic Health Connect mixed-summary acquisition only",
            System.getenv("HEALTHMD_CAPTURE_PROVIDER_MIXED_BODY") == "1")
        val root = TypeScriptDailyShadowTestSupport.root()
        val fixed = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-body-bmi" }
        assertEquals("ecef8fe32c4927ad6abf4ad5d140ca4308b1aae0160348bd1b3c5c48fbbb8103",
            sha256Hex(fixed.text("capture_utf8").encodeToByteArray()))
        assertEquals("8886f0e5a0a6d7e53107e88fbcf85445d8985fc530bf212ecc508fb3dd176f99",
            sha256Hex(fixed.text("artifact_plan_utf8").encodeToByteArray()))
        val library = requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY"))
        require(Files.isRegularFile(Path.of(library))) { "Pinned host core library required" }
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library)
        val run = requireNotNull(System.getenv("HEALTHMD_PROVIDER_MIXED_BODY_RUN"))
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}")))
        val parent = root.resolve(".pi/rn-migration/M2/v4-profile-next-owner-audit/raw-runs")
        Files.createDirectories(parent)
        val output = Files.createDirectory(parent.resolve(run))

        val day = LocalDate.of(2026, 3, 15)
        val zone = ZoneId.of("UTC")
        val features = mockk<HealthConnectFeatures>()
        every { features.getFeatureStatus(any()) } returns HealthConnectFeatures.FEATURE_STATUS_UNAVAILABLE
        val client = mockk<HealthConnectClient>()
        every { client.features } returns features
        val fixture = FrozenMixedBodySdkCapture(client, day)

        val preferences = mockk<SettingsRepository>()
        coEvery { preferences.getSelectedHealthProviderId() } returns "health_connect"
        coEvery { preferences.getSleepDayAttribution() } returns SleepDayAttribution.NIGHT_BEGINS
        val manager = HealthConnectManager(mockk<Context>(relaxed = true), client)
        val repository = HealthRepositoryImpl(HealthProviderRegistry(HealthConnectDataProvider(manager)), preferences)
        val context = repository.resolveCaptureContext(zone)
        assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS), context)
        val selectable = DataTypeSelection().deselectAll().copy(activity = true, body = true)
        val original = fixed.settings()
        val settings = original.copy(
            dataTypes = selectable, executionSleepCaptureContext = context, executionSleepCaptureAuthorityIsFrozen = true)
        assertEquals(ExportTarget.DEVICE_FOLDER, settings.exportTarget)
        assertEquals(WriteMode.OVERWRITE, settings.writeMode)
        assertTrue(settings.includeMetadata)
        assertFalse(settings.shouldFetchGranularData())
        assertFalse(settings.captureDetailSelection().any)
        assertNull(settings.executionEnginePin)
        val selection = settings.effectiveDataTypeSelection()
        assertEquals(selectable, selection)
        val data = repository.forCaptureOperation(settings).fetchHealthDataRange(
            dates = listOf(day), dataTypes = selection, includeGranularData = settings.shouldFetchGranularData(),
            zoneId = context.zoneId, sleepDayAttributionOverride = context.explicitSleepDayAttributionOverride,
            detail = settings.captureDetailSelection(),
        ).single().filtered(selection).filtered(settings.metricSelection, context)

        val capture = Json.encodeToString(HealthData.serializer(), data)
        save(output.resolve("inputs.json"), buildJsonObject {
            put("capture_utf8", capture)
            put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
            put("calendar_time_zone", context.zoneId.id)
            put("sleep_day_attribution", context.sleepDayAttribution.name)
            put("start_utc", fixture.instantStart.toString())
            put("end_utc", fixture.instantEnd.toString())
            put("steps", fixture.stepResult[StepsRecord.COUNT_TOTAL])
            put("weight_mean_kg", fixture.bodyMean[WeightRecord.WEIGHT_AVG]?.inKilograms)
            put("height_mean_m", fixture.bodyMean[HeightRecord.HEIGHT_AVG]?.inMeters)
            put("trace", JsonArray(fixture.transcript.map(::JsonPrimitive)))
            put("weights", JsonArray(fixture.weights.map { record ->
                buildJsonObject {
                    put("time", record.time.toString())
                    put("offset", record.zoneOffset.toString())
                    put("value_kg", record.weight.inKilograms)
                    put("client_record_id", record.metadata.clientRecordId)
                }
            }))
            put("heights", JsonArray(fixture.heights.map { record ->
                buildJsonObject {
                    put("time", record.time.toString())
                    put("offset", record.zoneOffset.toString())
                    put("value_m", record.height.inMeters)
                    put("client_record_id", record.metadata.clientRecordId)
                }
            }))
            put("raw_reads", JsonArray(fixture.reads.map { request ->
                buildJsonObject {
                    put("record_type", request.recordType.simpleName)
                    put("start_utc", request.timeRangeFilter.startTime.toString())
                    put("end_utc", request.timeRangeFilter.endTime.toString())
                    put("ascending", request.ascendingOrder)
                    put("page_size", request.pageSize)
                    put("page_token", request.pageToken)
                }
            }))
        })

        fixture.assertExactReadScope()
        assertEquals(fixed.text("capture_utf8"), capture)
        assertEquals(fixed.data(), data)
        assertEquals(81.0.toRawBits(), requireNotNull(data.body.weight).toRawBits())
        assertEquals(1.8.toRawBits(), requireNotNull(data.body.height).toRawBits())
        assertEquals(0x4039000000000000L, requireNotNull(data.body.bmi).toRawBits())

        val request = FrozenDailyAggregateExportRequest.capture(
            data, settings, AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow, fixed.ids())
        val native = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        save(output.resolve("kotlin-plan.json"), planFrame(native))
        val rust = HealthMdRustDailyAggregatePlanner().plan(request).plan
        save(output.resolve("rust-plan.json"), planFrame(rust))
        TypeScriptDailyShadowTestSupport.assertPlan(fixed.plan(), native)
        TypeScriptDailyShadowTestSupport.assertPlan(fixed.plan(), rust)
        assertEquals(713uL, native.totalByteCount)
        assertTrue(ExportArtifactPlanComparator().compare(native, rust).matches)
        assertEquals(planFrame(native), planFrame(rust))
    }

    private fun save(path: Path, json: JsonObject) {
        Files.write(path, json.toString().encodeToByteArray(), CREATE_NEW)
    }

    private fun planFrame(plan: ExportArtifactPlan): JsonObject = buildJsonObject {
        put("schema", plan.schema)
        put("artifact_plan_version", plan.artifactPlanVersion.toLong())
        put("request_id", plan.requestId)
        put("session_id", plan.sessionId)
        put("profile", plan.profile.name)
        put("total_byte_count", plan.totalByteCount.toLong())
        put("items", JsonArray(plan.items.map { item ->
            buildJsonObject {
                put("artifact_id", item.artifactId)
                put("relative_path", item.relativePath)
                put("media_type", item.mediaType)
                put("write_mode", item.writeMode.name)
                put("byte_count", item.byteCount.toLong())
                put("sha256", item.sha256)
                put("content_base64", Base64.getEncoder().encodeToString(item.content))
            }
        }))
    }
}


/** The shared immutable synthetic Health Connect donor used by the two test owners. */
internal class FrozenMixedBodySdkCapture(
    client: HealthConnectClient,
    day: LocalDate,
    beforeSteps: suspend (AggregateRequest) -> Unit = {},
) {
    private val dayStart = day.atStartOfDay()
    private val dayEnd = day.plusDays(1).atStartOfDay()
    val instantStart = dayStart.toInstant(ZoneOffset.UTC)
    val instantEnd = dayEnd.toInstant(ZoneOffset.UTC)
    private val aggregateRequest = AggregateRequest(
        setOf(StepsRecord.COUNT_TOTAL), TimeRangeFilter.between(instantStart, instantEnd))
    val stepResult = MixedBodySdkAggregationFixture.steps(1_234L)

    val activityPeriodRequest = AggregateGroupByPeriodRequest(
        setOf(
            ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL,
            TotalCaloriesBurnedRecord.ENERGY_TOTAL,
            BasalMetabolicRateRecord.BASAL_CALORIES_TOTAL,
            FloorsClimbedRecord.FLOORS_CLIMBED_TOTAL,
            DistanceRecord.DISTANCE_TOTAL,
            ElevationGainedRecord.ELEVATION_GAINED_TOTAL,
            WheelchairPushesRecord.COUNT_TOTAL,
        ),
        TimeRangeFilter.between(dayStart, dayEnd), Period.ofDays(1),
    )
    val bodyPeriodRequest = AggregateGroupByPeriodRequest(
        setOf(WeightRecord.WEIGHT_AVG, HeightRecord.HEIGHT_AVG),
        TimeRangeFilter.between(dayStart, dayEnd), Period.ofDays(1),
    )
    val bodyMean = MixedBodySdkAggregationFixture.bodyMean(80.0, 1.75)
    private val periodResult = MixedBodySdkAggregationFixture.period(bodyMean, dayStart, dayEnd)

    val early = day.atTime(9, 0).toInstant(ZoneOffset.UTC)
    val late = day.atTime(12, 0).toInstant(ZoneOffset.UTC)
    val weights = listOf(
        WeightRecord(early, ZoneOffset.UTC, Mass.kilograms(79.0), Metadata.manualEntry("synthetic-mixed-weight-early")),
        WeightRecord(late, ZoneOffset.UTC, Mass.kilograms(81.0), Metadata.manualEntry("synthetic-mixed-weight-late")),
    )
    val heights = listOf(
        HeightRecord(early, ZoneOffset.UTC, Length.meters(1.7), Metadata.manualEntry("synthetic-mixed-height-early")),
        HeightRecord(late, ZoneOffset.UTC, Length.meters(1.8), Metadata.manualEntry("synthetic-mixed-height-late")),
    )
    val transcript = mutableListOf<String>()
    val reads = mutableListOf<ReadRecordsRequest<*>>()

    init {
        assertEquals(1_234L, stepResult[StepsRecord.COUNT_TOTAL])
        assertEquals(Mass.kilograms(80.0), bodyMean[WeightRecord.WEIGHT_AVG])
        assertEquals(Length.meters(1.75), bodyMean[HeightRecord.HEIGHT_AVG])
        coEvery { client.aggregate(any()) } coAnswers {
            assertEquals(aggregateRequest, firstArg<AggregateRequest>())
            beforeSteps(firstArg<AggregateRequest>())
            transcript += "aggregate:steps"
            stepResult
        }
        coEvery { client.aggregateGroupByPeriod(any()) } answers {
            when (firstArg<AggregateGroupByPeriodRequest>()) {
                activityPeriodRequest -> {
                    transcript += "period:activity"
                    emptyList()
                }
                bodyPeriodRequest -> {
                    transcript += "period:body"
                    listOf(periodResult)
                }
                else -> throw AssertionError("Unexpected synthetic period request")
            }
        }
        coEvery { client.readRecords(any<ReadRecordsRequest<Record>>()) } answers {
            val request = firstArg<ReadRecordsRequest<*>>()
            reads += request
            transcript += "read:${request.recordType.simpleName}"
            val records: List<Record> = when (request.recordType) {
                WeightRecord::class -> weights
                HeightRecord::class -> heights
                else -> emptyList()
            }
            ReadRecordsResponse(records, null)
        }
    }

    fun assertExactReadScope() {
        val readTypes = listOf(ExerciseSessionRecord::class, WeightRecord::class, HeightRecord::class,
            BodyFatRecord::class, LeanBodyMassRecord::class, BodyWaterMassRecord::class, BoneMassRecord::class)
        assertEquals(listOf("aggregate:steps", "period:activity", "period:body") +
            readTypes.map { "read:${it.simpleName}" }, transcript)
        assertEquals(readTypes, reads.map { it.recordType })
        assertTrue(reads.all {
            it.timeRangeFilter.startTime == instantStart && it.timeRangeFilter.endTime == instantEnd &&
                it.ascendingOrder && it.pageSize == 1_000 && it.pageToken == null && it.dataOriginFilter.isEmpty()
        })
    }
}
