package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.pm.PackageManager
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.BuildConfig
import com.healthmd.core.HealthMdCoreService
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.DailyAggregateNativePlanBuilder
import com.healthmd.domain.exportengine.DailyAggregateRustPlanner
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactPlanComparator
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.HealthMdRustDailyAggregatePlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.NativeTypeScriptSparseV5FramedPlanner
import com.healthmd.domain.exportengine.ProductionDailyAggregateNativePlanBuilder
import com.healthmd.domain.exportengine.ShadowComparisonDiagnostic
import com.healthmd.domain.exportengine.ShadowExportDiagnosticSink
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.domain.exportengine.nativeTypeScriptDailyShadowHostFactory
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.io.DataInputStream
import java.security.MessageDigest
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Explicit synthetic comparison. Native Kotlin and JNI retain the selected plan. */
class SparseV5JsonCsvHermesTest {
    @Test fun explicitFreshSparseV5JsonCsvCandidateMatchesPackagedHermes() = runBlocking {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        assertTrue(instrumentation is StrictSyntheticRunner)
        val context = instrumentation.targetContext
        assertEquals(StrictSyntheticRunner.PACKAGE, context.packageName)
        assertEquals(StrictSyntheticRunner.PACKAGE, instrumentation.context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(android.Manifest.permission.INTERNET))
        assertTrue(BuildConfig.DEBUG)
        assertEquals("shadow", BuildConfig.EXPORT_ENGINE_ANDROID_ANALYTICAL_V5)

        val corpusBytes = ByteArray(4870)
        DataInputStream(context.assets.open("android-v5-sparse-steps-json-csv-framed-owner-v1.json")).use { input ->
            input.readFully(corpusBytes)
            assertEquals(-1, input.read())
        }
        assertEquals("3bb6d5b54c2552cf93c4189bd50c6d9502ee1892d166008d6ca678f361e8432c", sha256(corpusBytes))
        val corpus = Json.parseToJsonElement(corpusBytes.decodeToString()).jsonObject
        assertEquals("healthmd.synthetic_android_v5_sparse_steps_json_csv_framed_owner", corpus.text("schema"))
        assertEquals("1", corpus.text("schema_version"))
        val source = corpus.getValue("source_provenance").jsonObject
        assertEquals("d11f2235ffb3cd34b65d171c10a0e34ae061c2f6", source.text("actual_source_base"))
        assertEquals("3cd93b489eba6d4708ca68ed33b6063cff417d3d0795dc652d970666f3a5fbe8", source.text("owning_source_sha256"))
        assertEquals("7bf6e6145f59829673eac1a42d83a278466de1f0", source.text("integrated_checkpoint"))
        assertEquals("3ccc5d8a24acfcc11834c9c3027603b87cd91689af3b63a96e644d196a9c3972", source.text("integration_receipt_sha256"))
        assertEquals("39caa432a712e7374b4c7444170dbe1fd0eb913caaa97d5fcaf048a64fe34f7b", source.text("independent_observation_sha256"))

        val frames = corpus.getValue("accepted_frames").jsonArray.map { it.jsonObject }
        assertEquals(2, frames.size)
        assertEquals("""{"version":1,"op":"planSparseV5JsonCsv"}""", frames.first().text("control_utf8"))
        val typedBytes = Base64.getDecoder().decode(frames.first().text("chunk_base64"))
        assertEquals(558, typedBytes.size)
        assertEquals(corpus.text("typed_input_sha256"), sha256(typedBytes))
        val typed = Json.parseToJsonElement(typedBytes.decodeToString()).jsonObject
        val ids = DailyAggregateExportIds(typed.text("request_id"), typed.text("session_id"))
        assertEquals("""{"version":1,"op":"disposeSession"}""", frames.last().text("control_utf8"))
        assertEquals("", frames.last().text("chunk_base64"))
        assertEquals("""{"ok":true,"result":null}""", frames.last().text("response_utf8"))

        val expectedText = corpus.text("native_plan_utf8")
        assertEquals(1298, expectedText.encodeToByteArray().size)
        assertEquals("c5c06901636ad1c3683765fe52c32bdd58a9dc50cb8129b36aaf1fcd35eda647", sha256(expectedText.encodeToByteArray()))
        val expected = Json.parseToJsonElement(expectedText).jsonObject
        assertEquals(ids.requestId, expected.text("request_id"))
        assertEquals(ids.sessionId, expected.text("session_id"))
        val profile = AndroidExportProfile.android_analytical_v5
        val data = Json.decodeFromString(HealthData.serializer(), corpus.text("post_filter_capture_utf8"))
        val saved = Json.decodeFromString(ExportSettings.serializer(), corpus.text("native_saved_settings_utf8"))
        val formats = listOf(ExportFormat.JSON, ExportFormat.CSV)
        assertEquals(LocalDate.of(2026, 3, 15), data.date)
        assertEquals(1234, data.activity.steps)
        assertEquals(formats, saved.selectedExportFormats.toList())
        assertEquals(ExportFormat.JSON, saved.exportFormat)
        assertNull(saved.executionSleepCaptureContext)
        assertNull(saved.executionEnginePin)
        assertFalse(saved.executionSleepCaptureAuthorityIsFrozen)
        val clock = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        val settings = saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true)

        fun assertExactPlan(actual: ExportArtifactPlan) {
            assertEquals(expectedText, planJson(actual).toString())
            assertEquals(profile, actual.profile)
            assertEquals(1u, actual.artifactPlanVersion)
            assertEquals(336uL, actual.totalByteCount)
            assertEquals(listOf(197uL, 139uL), actual.items.map { it.byteCount })
            assertEquals(listOf("health/2026-03-15.json", "health/2026-03-15.csv"), actual.items.map { it.relativePath })
        }

        val core = HealthMdCoreService()
        val native = ProductionDailyAggregateNativePlanBuilder(
            MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter())
        val rust = HealthMdRustDailyAggregatePlanner(coreService = core,
            zoneIdProvider = { error("Frozen v5 planner must not consult the ambient clock") })
        val factory = nativeTypeScriptDailyShadowHostFactory(context)
        var starts = 0
        var reads = 0
        var hosts = 0
        var closes = 0
        var cancels = 0
        var exchanges = 0
        var actualHost: TypeScriptDailyShadowHostClient? = null
        val client = NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory {
            hosts++
            val host = factory.create().also { actualHost = it }
            object : TypeScriptDailyShadowHostClient by host {
                override fun execute(controlJSON: String, chunkBase64: String): String {
                    val frame = frames[exchanges]
                    assertEquals(frame.text("control_utf8"), controlJSON)
                    assertEquals(frame.text("chunk_base64"), chunkBase64)
                    val response = host.execute(controlJSON, chunkBase64)
                    assertEquals(frame.text("response_utf8"), response)
                    exchanges++
                    return response
                }
                override fun close() {
                    closes++
                    host.close()
                }
                override fun cancel() {
                    cancels++
                    host.cancel()
                }
            }
        })

        suspend fun verifySelection(marked: Boolean) {
            var captured: FrozenDailyAggregateExportRequest? = null
            var incumbent: ExportArtifactPlan? = null
            var nativeRust: ExportArtifactPlan? = null
            val diagnostics = mutableListOf<ShadowComparisonDiagnostic>()
            val planner = AndroidDailyAggregateExportPlanner(
                nativePlanner = DailyAggregateNativePlanBuilder {
                    captured = it
                    native.plan(it).also { plan -> incumbent = plan }
                },
                rustPlanner = DailyAggregateRustPlanner {
                    assertSame(captured, it)
                    rust.plan(it).also { result -> nativeRust = result.plan }
                },
                diagnosticSink = ShadowExportDiagnosticSink { diagnostics += it as ShadowComparisonDiagnostic },
                idSource = DailyAggregateExportIdSource { ids },
            )
            val selected = planner.plan(data, settings)
            check(selected is LocalDailyAggregatePlanningResult.Planned)
            assertEquals(ExportEngineMode.shadow, selected.mode)
            assertEquals(formats, selected.formats)
            assertSame(incumbent, selected.plan)
            assertTrue(diagnostics.single().comparison.matches)
            assertExactPlan(selected.plan)
            assertExactPlan(checkNotNull(nativeRust))
            val request = checkNotNull(captured)
            assertEquals(profile, request.profile)
            assertEquals(clock, request.captureContext)
            assertNull(request.suppliedPin)

            if (marked) {
                starts++
                val readiness = core.checkReadiness()
                assertTrue(readiness.isReady)
                assertEquals(2u, readiness.buildInfo.renderProfileRevision)
                reads++
                val registry = core.getMetricRegistry(profile.coreProfile, profile.contractVersions.registry)
                val candidate = client.planJsonCsv(request, saved, registry)
                assertExactPlan(candidate)
                assertTrue(ExportArtifactPlanComparator().compare(selected.plan, candidate).matches)
                assertSame(incumbent, selected.plan)
                assertExactPlan(selected.plan)
            }
        }

        verifySelection(marked = false)
        assertEquals(listOf(0, 0, 0, 0, 0, 0), listOf(starts, reads, hosts, exchanges, closes, cancels))
        assertNull(actualHost)
        verifySelection(marked = true)
        assertEquals(listOf(1, 1, 1, 2, 1, 0), listOf(starts, reads, hosts, exchanges, closes, cancels))
        try {
            checkNotNull(actualHost).execute(frames.first().text("control_utf8"), frames.first().text("chunk_base64"))
            fail("Closed v5 JSON and CSV host accepted another operation")
        } catch (error: HealthMdDailyShadowHost.HostException) {
            assertEquals("host_disposed", error.code)
        }
    }

    private fun planJson(plan: ExportArtifactPlan) = buildJsonObject {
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

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it) }
}
