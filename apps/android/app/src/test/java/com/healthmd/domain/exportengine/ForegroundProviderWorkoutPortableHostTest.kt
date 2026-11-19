package com.healthmd.domain.exportengine

import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WorkoutData
import com.healthmd.domain.model.WorkoutRouteAccess
import com.healthmd.domain.model.WorkoutType
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport.string
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

class ForegroundProviderWorkoutPortableHostTest {
    @Test
    fun historicalProviderRunningSessionUsesPackagedNode(): Unit = runBlocking {
        assumeTrue("Explicit synthetic Health Connect workout comparison only",
            System.getenv("HEALTHMD_COMPARE_HISTORICAL_PROVIDER_WORKOUT") == "1")
        val root = TypeScriptDailyShadowTestSupport.root()
        val lane = root.resolve(".pi/rn-migration/M2/foreground-workout-owner-analysis")
        val witness = readWitness(
            lane.resolve("combined-11b6fd399/receipt.json"),
            "f309fc95ff67268a2f702b0a7c31f3a9c3f7c192170df7304cab22d6235c3c8c",
            lane.resolve("raw-runs"), listOf("combined-11b6fd399-1", "combined-11b6fd399-2"),
            mapOf(
                "inputs.json" to (2732 to "8009439e46a228816391b9fea2691fd53ece66ed733cdd9fca70ff30424e8b00"),
                "kotlin-plan.json" to (2923 to "97301dd1ea47b52b933c2d825db4998d2f79d9b653a9fd7ee9d4324fcd263057"),
                "rust-plan.json" to (2923 to "97301dd1ea47b52b933c2d825db4998d2f79d9b653a9fd7ee9d4324fcd263057"),
            ),
        )
        compareWithPackagedNode(root, witness, lane.resolve("portable-next/raw-runs"),
            requireNotNull(System.getenv("HEALTHMD_HISTORICAL_PROVIDER_WORKOUT_COMPARE_RUN")))
    }

    @Test
    fun persistedProviderRunningSessionUsesPackagedNode(): Unit = runBlocking {
        assumeTrue("Explicit synthetic persisted Health Connect workout comparison only",
            System.getenv("HEALTHMD_COMPARE_PERSISTED_PROVIDER_WORKOUT") == "1")
        val root = TypeScriptDailyShadowTestSupport.root()
        val lane = root.resolve(".pi/rn-migration/M2/foreground-workout-owner-analysis/owner-next")
        val witness = readWitness(
            lane.resolve("combined-r2/receipt.json"),
            "d649f16fa63d608da59525cb8061e10b8098ecc6c2017eec88c6270ccdc820f9",
            lane.resolve("read-side-runs"), listOf("combined-r2-1", "combined-r2-2"),
            mapOf(
                "inputs.json" to (3005 to "6835faafb88d7c22b81f9b466cf380fd12de757bc383ca56b19f444cc3d00c71"),
                "kotlin-plan.json" to (3219 to "fc2e09e91492c5cd26e7d27d9fc46c6bf9cf5e54bd8653048445e59e4f3c7584"),
                "rust-plan.json" to (3219 to "fc2e09e91492c5cd26e7d27d9fc46c6bf9cf5e54bd8653048445e59e4f3c7584"),
                "platform-read-provenance.json" to (466 to "f12621fa0acddbd736f3d0578b2c10362607ebb70a608a8bd68c71460ad7972f"),
            ),
        )
        compareWithPackagedNode(root, witness, lane.resolve("read-side-portable-next/raw-runs"),
            requireNotNull(System.getenv("HEALTHMD_PERSISTED_PROVIDER_WORKOUT_COMPARE_RUN")))
    }

    private suspend fun compareWithPackagedNode(root: Path, witness: NativeWitness, parent: Path, run: String) {
        val (input, expectedPlan, provenance) = witness
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}")))
        Files.createDirectories(parent)
        val output = Files.createDirectory(parent.resolve(run))

        val library = requireNotNull(System.getenv("HEALTHMD_HOST_CORE_LIBRARY"))
        require(Files.isRegularFile(Path.of(library))) { "Pinned host core library required" }
        val node = Path.of(requireNotNull(System.getenv("HEALTHMD_NODE_BINARY")))
        require(node.isAbsolute && Files.isExecutable(node)) { "Pinned packaged Node executable required" }
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", library)

        val data = Json.decodeFromString(HealthData.serializer(), input.string("capture_utf8"))
        val context = AndroidCaptureContext(ZoneId.of(input.string("calendar_time_zone")),
            SleepDayAttribution.valueOf(input.string("sleep_day_attribution")))
        val settings = Json.decodeFromString(ExportSettings.serializer(), input.string("settings_utf8")).copy(
            executionSleepCaptureContext = context,
            executionSleepCaptureAuthorityIsFrozen = true,
        )
        val request = FrozenDailyAggregateExportRequest.capture(
            data, settings, AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow,
            DailyAggregateExportIds(expectedPlan.string("request_id"), expectedPlan.string("session_id")),
        )
        val projected = request.forFreshForegroundShadow()
        assertSame(data, projected.data)
        assertEquals("UTC", context.zoneId.id)
        assertEquals(SleepDayAttribution.NIGHT_BEGINS, context.sleepDayAttribution)
        assertNull(request.captureContext?.exportProfileID)
        assertEquals(context.copy(exportProfileID = request.profile.publicProfileId), projected.captureContext)
        val workout = data.workouts.single()
        assertEquals(WorkoutType.RUNNING, workout.workoutType)
        assertEquals(input.string("source_start"), workout.exactStartTime?.instant().toString())
        assertEquals(input.string("source_end"), workout.exactEndTime?.instant().toString())
        assertEquals(input.string("client_record_id"), workout.identity?.clientRecordId)
        assertNull(workout.distance)
        assertNull(workout.calories)
        provenance?.let { assertPersistedSource(workout, it) }

        val core = HealthMdCoreService()
        val kotlin = TypeScriptDailyShadowTestSupport.nativePlanner().plan(request)
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core).plan(request).plan
        TypeScriptDailyShadowTestSupport.assertPlan(expectedPlan, kotlin)
        TypeScriptDailyShadowTestSupport.assertPlan(expectedPlan, rust)
        assertTrue(ExportArtifactPlanComparator().compare(kotlin, rust).matches)

        var registryReads = 0
        var host: TypeScriptDailyShadowProcessHost? = null
        val planner = NativeTypeScriptDailyShadowPlanner(
            registryProvider = TypeScriptDailyShadowRegistryProvider { received ->
                assertSame(projected, received)
                registryReads += 1
                core.getMetricRegistry(received.profile.coreProfile, received.profile.contractVersions.registry)
            },
            hostFactory = TypeScriptDailyShadowHostFactory {
                check(host == null)
                TypeScriptDailyShadowProcessHost(root).also { host = it }
            },
        )
        val candidate = try {
            planner.plan(projected)
        } finally {
            host?.let { observed ->
                try {
                    val semantic = ByteArrayOutputStream()
                    for ((offset, bytes) in observed.semanticReads) {
                        assertEquals(semantic.size(), offset)
                        semantic.write(bytes)
                    }
                    writeFrame(output.resolve("accepted-frames.json"), buildJsonObject {
                        put("uploads", JsonArray(observed.uploads.map { (kind, bytes) ->
                            buildJsonObject {
                                put("kind", kind)
                                put("input_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(bytes))
                            }
                        }))
                        put("semantic_result_utf8", TypeScriptDailyShadowTestSupport.strictUtf8(semantic.toByteArray()))
                    })
                    writeFrame(output.resolve("host-outcome.json"), buildJsonObject {
                        put("registry_reads", registryReads)
                        put("close_calls", observed.closeCalls)
                        put("cancel_calls", observed.cancelCalls)
                        put("diagnostic_bytes", observed.diagnosticBytes)
                        observed.lastFailure?.let { (stage, code) ->
                            put("failure_stage", stage)
                            put("failure_code", code)
                        }
                    })
                } finally {
                    if (observed.isProcessAlive) observed.close()
                }
            }
        }
        writeFrame(output.resolve("candidate-plan.json"), planFrame(candidate))
        TypeScriptDailyShadowTestSupport.assertPlan(expectedPlan, candidate)
        assertTrue(ExportArtifactPlanComparator().compare(kotlin, candidate).matches)
        val observed = requireNotNull(host)
        assertEquals(1, registryReads)
        assertEquals(listOf("semantic_configuration", "semantic_batch", "render_configuration", "render_batch"),
            observed.uploads.map { it.first })
        assertTrue(observed.semanticReads.isNotEmpty())
        assertEquals(1, observed.closeCalls)
        assertEquals(0, observed.cancelCalls)
        assertEquals(0L, observed.diagnosticBytes)
        assertNull(observed.lastFailure)
        assertFalse(observed.isProcessAlive)
    }

    private fun assertPersistedSource(workout: WorkoutData, provenance: JsonObject) {
        val identity = requireNotNull(workout.identity)
        assertEquals("ExerciseSessionRecord", provenance.string("record_type"))
        assertEquals(provenance.string("exercise_type"), workout.workoutType.name)
        assertEquals(provenance.string("source_start"), workout.exactStartTime?.instant().toString())
        assertEquals(provenance.string("source_end"), workout.exactEndTime?.instant().toString())
        assertEquals(provenance.string("source_start_offset"), workout.exactStartTime?.offset)
        assertEquals(provenance.string("source_end_offset"), workout.exactEndTime?.offset)
        assertEquals(provenance.string("client_record_id"), identity.clientRecordId)
        assertEquals(provenance.string("client_record_version").toLong(), identity.clientRecordVersion)
        assertEquals(provenance.string("origin"), identity.origin)
        assertEquals(provenance.string("store_id"), workout.id)
        assertEquals(workout.id, identity.nativeId)
        assertEquals(provenance.string("last_modified"), identity.lastModified?.instant().toString())
        assertFalse(identity.isSynthetic)
        assertNull(identity.syntheticId)
        assertEquals(WorkoutRouteAccess.NO_DATA, workout.routeAccess)
        assertTrue(workout.route.isEmpty())
        assertEquals(mapOf(
            "exercise_type_raw" to "56",
            "client_record_id" to provenance.string("client_record_id"),
            "client_record_version" to provenance.string("client_record_version"),
            "data_origin_package" to provenance.string("origin"),
            "health_connect_id" to provenance.string("store_id"),
            "last_modified_time" to provenance.string("last_modified"),
            "recording_method" to provenance.string("recording_method"),
        ), workout.metadata)
    }

    private data class NativeWitness(val input: JsonObject, val plan: JsonObject, val provenance: JsonObject?)

    private fun readWitness(
        receipt: Path,
        receiptHash: String,
        directory: Path,
        runIds: List<String>,
        witness: Map<String, Pair<Int, String>>,
    ): NativeWitness {
        val manifest = parse(readPinned(receipt, 65536, receiptHash))
        assertEquals("passed", manifest.string("status"))
        val entries = manifest.getValue("runs").jsonArray.map { it.jsonObject }
        assertEquals(runIds, entries.map { it.string("id") })
        val runs = entries.map { entry ->
            assertEquals("0", entry.string("exit"))
            val run = directory.resolve(entry.string("id"))
            witness.mapValues { (filename, pin) ->
                assertEquals(pin.second, entry.getValue("witness").jsonObject.string(filename))
                readPinned(run.resolve(filename), pin.first, pin.second).also {
                    assertEquals(pin.first, it.size)
                }
            }
        }
        for (name in witness.keys) assertArrayEquals(runs[0].getValue(name), runs[1].getValue(name))
        assertArrayEquals(runs[0].getValue("kotlin-plan.json"), runs[0].getValue("rust-plan.json"))
        return NativeWitness(parse(runs[0].getValue("inputs.json")), parse(runs[0].getValue("kotlin-plan.json")),
            runs[0]["platform-read-provenance.json"]?.let(::parse))
    }

    private fun readPinned(path: Path, limit: Int, expectedHash: String): ByteArray {
        val bytes = Files.newInputStream(path).use { it.readNBytes(limit + 1) }
        require(bytes.size <= limit) { "Synthetic witness byte bound exceeded" }
        assertEquals(expectedHash, sha256Hex(bytes))
        return bytes
    }

    private fun parse(bytes: ByteArray): JsonObject =
        Json.parseToJsonElement(TypeScriptDailyShadowTestSupport.strictUtf8(bytes)).jsonObject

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
