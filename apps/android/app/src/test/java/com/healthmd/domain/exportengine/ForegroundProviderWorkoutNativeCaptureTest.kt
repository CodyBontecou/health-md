package com.healthmd.domain.exportengine

import android.app.Application
import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.ExerciseRouteResult
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.response.ReadRecordsResponse
import com.healthmd.data.health.HealthConnectDataProvider
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.HealthProviderRegistry
import com.healthmd.data.health.HealthRepositoryImpl
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WorkoutRouteAccess
import com.healthmd.domain.model.WorkoutType
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.domain.repository.forCaptureOperation
import com.healthmd.rawexport.ExerciseRouteConsentGateway
import com.healthmd.rawexport.withInteractiveRouteConsent
import io.mockk.coEvery
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Base64
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class ForegroundProviderWorkoutNativeCaptureTest {
    @Test
    fun captureHistoricalForegroundRunningSessionThroughNativeAndRustOracle(): Unit = runBlocking {
        assumeTrue("Explicit synthetic Health Connect workout acquisition only",
            System.getenv("HEALTHMD_CAPTURE_HISTORICAL_PROVIDER_WORKOUT") == "1")
        HistoricalRunningNativeOracle.capture()
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35])
class ForegroundProviderWorkoutReadSideNativeCaptureTest {
    @Test
    fun capturePersistedForegroundRunningSessionThroughNativeAndRustOracle(): Unit = runBlocking {
        assumeTrue("Explicit synthetic stored Health Connect workout acquisition only",
            System.getenv("HEALTHMD_CAPTURE_PERSISTED_PROVIDER_WORKOUT") == "1")
        HistoricalRunningNativeOracle.capture(StoredWorkoutProvenance(
            id = "b9f7233d-1998-4e5b-87d2-7362a252b0ab",
            origin = "com.healthmd.synthetic.workoutsource",
            lastModified = Instant.parse("2026-03-15T00:31:00.123Z"),
        ))
    }
}

private data class StoredWorkoutProvenance(val id: String, val origin: String, val lastModified: Instant)

private object HistoricalRunningNativeOracle {
    suspend fun capture(stored: StoredWorkoutProvenance? = null) {
        val library = requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY"))
        require(Files.isRegularFile(Path.of(library))) { "Pinned host core library required" }
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library)
        val runVariable = if (stored == null) "HEALTHMD_HISTORICAL_PROVIDER_WORKOUT_RUN"
            else "HEALTHMD_PERSISTED_PROVIDER_WORKOUT_RUN"
        val run = requireNotNull(System.getenv(runVariable))
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}")))
        val root = TypeScriptDailyShadowTestSupport.root()
        val analysis = root.resolve(".pi/rn-migration/M2/foreground-workout-owner-analysis")
        val lane = if (stored == null) analysis.resolve("raw-runs") else analysis.resolve("owner-next/read-side-runs")
        Files.createDirectories(lane)
        val output = Files.createDirectory(lane.resolve(run))

        val day = LocalDate.of(2026, 3, 15)
        val zone = ZoneId.of("UTC")
        val start = day.atStartOfDay().toInstant(ZoneOffset.UTC)
        val end = start.plusSeconds(1800)
        val clientRecordId = "synthetic-v4-provider-running-session"
        val session = if (stored == null) ExerciseSessionRecord(
            startTime = start,
            startZoneOffset = ZoneOffset.UTC,
            endTime = end,
            endZoneOffset = ZoneOffset.UTC,
            exerciseType = ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
            metadata = Metadata.manualEntry(clientRecordId = clientRecordId),
        ) else WorkoutPlatformReadFixture.running(start, end, clientRecordId, stored.id, stored.origin, stored.lastModified)
        if (stored != null) {
            assertEquals(stored.id, session.metadata.id)
            assertEquals(stored.origin, session.metadata.dataOrigin.packageName)
            assertEquals(stored.lastModified, session.metadata.lastModifiedTime)
            assertEquals(clientRecordId, session.metadata.clientRecordId)
            assertEquals(0L, session.metadata.clientRecordVersion)
            assertEquals(Metadata.RECORDING_METHOD_MANUAL_ENTRY, session.metadata.recordingMethod)
            assertEquals(ExerciseSessionRecord.EXERCISE_TYPE_RUNNING, session.exerciseType)
            assertEquals(ZoneOffset.UTC, session.startZoneOffset)
            assertEquals(ZoneOffset.UTC, session.endZoneOffset)
            assertTrue(session.exerciseRouteResult is ExerciseRouteResult.NoData)
            writeFrame(output.resolve("platform-read-provenance.json"), buildJsonObject {
                put("record_type", "ExerciseSessionRecord")
                put("exercise_type", "RUNNING")
                put("source_start", session.startTime.toString())
                put("source_end", session.endTime.toString())
                put("source_start_offset", session.startZoneOffset.toString())
                put("source_end_offset", session.endZoneOffset.toString())
                put("store_id", session.metadata.id)
                put("origin", session.metadata.dataOrigin.packageName)
                put("last_modified", session.metadata.lastModifiedTime.toString())
                put("client_record_id", session.metadata.clientRecordId)
                put("client_record_version", session.metadata.clientRecordVersion)
                put("recording_method", "manual_entry")
                put("route", "absent")
            })
        }
        val requests = mutableListOf<ReadRecordsRequest<*>>()
        val client = mockk<HealthConnectClient>()
        coEvery { client.readRecords(any<ReadRecordsRequest<Record>>()) } answers {
            val request = firstArg<ReadRecordsRequest<*>>()
            requests += request
            val records: List<Record> =
                if (request.recordType == ExerciseSessionRecord::class) listOf(session) else emptyList()
            ReadRecordsResponse(records, null)
        }
        var routeRequests = 0
        val manager = HealthConnectManager(
            mockk<Context>(relaxed = true), client,
            ExerciseRouteConsentGateway {
                routeRequests += 1
                emptyMap()
            },
        )
        val preferences = mockk<SettingsRepository>()
        coEvery { preferences.getSelectedHealthProviderId() } returns "health_connect"
        coEvery { preferences.getSleepDayAttribution() } returns SleepDayAttribution.NIGHT_BEGINS
        val repository = HealthRepositoryImpl(HealthProviderRegistry(HealthConnectDataProvider(manager)), preferences)
        val context = repository.resolveCaptureContext(zone)
        assertEquals(AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS), context)
        val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
        val settings = ExportSettings(
            exportTarget = ExportTarget.DEVICE_FOLDER,
            exportFormats = formats.toSet(),
            writeMode = WriteMode.OVERWRITE,
            dataTypes = DataTypeSelection().deselectAll().copy(workouts = true),
            executionSleepCaptureContext = context,
            executionSleepCaptureAuthorityIsFrozen = true,
        )
        val selection = settings.effectiveDataTypeSelection()
        val granular = settings.shouldFetchGranularData()
        val detail = settings.captureDetailSelection()
        assertEquals(DataTypeSelection().deselectAll().copy(workouts = true), selection)
        assertFalse(granular)
        assertFalse(detail.any)
        assertNull(settings.executionEnginePin)
        val operation = repository.forCaptureOperation(settings)
        val data = withInteractiveRouteConsent {
            operation.authorizeExerciseRouteConsent(listOf(day), selection, granular, zone, detail)
            operation.fetchHealthDataRange(
                dates = listOf(day),
                dataTypes = selection,
                includeGranularData = granular,
                zoneId = context.zoneId,
                sleepDayAttributionOverride = context.explicitSleepDayAttributionOverride,
                detail = detail,
            ).single().filtered(selection).filtered(settings.metricSelection, context)
        }
        val request = FrozenDailyAggregateExportRequest.capture(
            data, settings, AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow,
            DailyAggregateExportIds("migration-historical-provider-workout-request",
                "migration-historical-provider-workout-session"),
        )
        val input = buildJsonObject {
            put("capture_utf8", Json.encodeToString(HealthData.serializer(), data))
            put("settings_utf8", Json.encodeToString(ExportSettings.serializer(), settings))
            put("calendar_time_zone", context.zoneId.id)
            put("sleep_day_attribution", context.sleepDayAttribution.name)
            put("source_start", start.toString())
            put("source_end", end.toString())
            put("client_record_id", clientRecordId)
            put("sdk_reads", JsonArray(requests.map { observed ->
                buildJsonObject {
                    put("record_type", observed.recordType.simpleName)
                    put("start_time", requireNotNull(observed.timeRangeFilter.startTime).toString())
                    put("end_time", requireNotNull(observed.timeRangeFilter.endTime).toString())
                    put("ascending", observed.ascendingOrder)
                    put("page_token", observed.pageToken)
                }
            }))
            put("route_gateway_calls", routeRequests)
        }
        writeFrame(output.resolve("inputs.json"), input)

        assertEquals(0, routeRequests)
        assertEquals(2, requests.count { it.recordType == ExerciseSessionRecord::class })
        val nextDay = day.plusDays(1).atStartOfDay().toInstant(ZoneOffset.UTC)
        assertTrue(requests.all {
            it.timeRangeFilter.startTime == start && it.timeRangeFilter.endTime == nextDay &&
                it.ascendingOrder && it.pageToken == null
        })
        assertEquals(day, data.date)
        assertTrue(data.hasAnyData)
        assertEquals(HealthData(day), data.copy(workouts = emptyList()))
        val workout = data.workouts.single()
        assertEquals(WorkoutType.RUNNING, workout.workoutType)
        assertEquals(start, workout.exactStartTime?.instant())
        assertEquals(end, workout.exactEndTime?.instant())
        assertNotNull(workout.identity)
        assertNull(workout.calories)
        assertNull(workout.distance)
        assertEquals(WorkoutRouteAccess.NO_DATA, workout.routeAccess)
        assertTrue(workout.correlatedSourceIds.isEmpty())
        if (stored != null) assertStoredCaptureDiff(analysis, input, data, stored)

        val kotlin = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        val kotlinFrame = planFrame(kotlin)
        writeFrame(output.resolve("kotlin-plan.json"), kotlinFrame)
        val rust = HealthMdRustDailyAggregatePlanner().plan(request).plan
        val rustFrame = planFrame(rust)
        writeFrame(output.resolve("rust-plan.json"), rustFrame)

        assertEquals(formats, request.formats)
        assertEquals(formats.map(request::relativePath), kotlin.items.map { it.relativePath })
        assertTrue(ExportArtifactPlanComparator().compare(kotlin, rust).matches)
        assertEquals(kotlinFrame, rustFrame)
    }

    private fun assertStoredCaptureDiff(
        analysis: Path,
        input: JsonObject,
        data: HealthData,
        stored: StoredWorkoutProvenance,
    ) {
        val oldInputs = Files.readAllBytes(analysis.resolve("raw-runs/combined-11b6fd399-1/inputs.json"))
        assertEquals(2732, oldInputs.size)
        assertEquals("8009439e46a228816391b9fea2691fd53ece66ed733cdd9fca70ff30424e8b00", sha256Hex(oldInputs))
        val old = Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(oldInputs)).jsonObject
        assertEquals(old - "capture_utf8", input - "capture_utf8")
        val prior = Json.decodeFromString(HealthData.serializer(), old.getValue("capture_utf8").jsonPrimitive.content)
        val priorWorkout = prior.workouts.single()
        assertTrue(priorWorkout.identity?.isSynthetic == true)
        val workout = data.workouts.single()
        val actual = requireNotNull(workout.identity)
        assertEquals(stored.id, workout.id)
        assertEquals(stored.id, actual.nativeId)
        assertEquals(stored.origin, actual.origin)
        assertEquals(stored.lastModified, actual.lastModified?.instant())
        assertFalse(actual.isSynthetic)
        assertNull(actual.syntheticId)
        assertEquals(priorWorkout.identity?.clientRecordId, actual.clientRecordId)
        assertEquals(priorWorkout.identity?.clientRecordVersion, actual.clientRecordVersion)
        val persistedFields = mapOf(
            "data_origin_package" to stored.origin,
            "health_connect_id" to stored.id,
            "last_modified_time" to stored.lastModified.toString(),
        )
        assertEquals(priorWorkout.metadata + persistedFields, workout.metadata)
        val normalized = workout.copy(id = priorWorkout.id, identity = priorWorkout.identity,
            metadata = workout.metadata - persistedFields.keys)
        assertEquals(prior, data.copy(workouts = listOf(normalized)))
    }

    private fun writeFrame(path: Path, frame: JsonObject) {
        Files.write(path, frame.toString().encodeToByteArray(), CREATE_NEW)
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
