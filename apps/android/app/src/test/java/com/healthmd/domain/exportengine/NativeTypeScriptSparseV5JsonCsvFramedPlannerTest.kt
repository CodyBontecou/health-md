package com.healthmd.domain.exportengine

import com.google.common.truth.Truth.assertThat
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WriteMode
import java.nio.file.Files
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Test

/** Fixture frames qualify the native reader; actual packaged-host execution is a separate gate. */
class NativeTypeScriptSparseV5JsonCsvFramedPlannerTest {
    @Test fun measuredPlanAndExactTypedIngressStayOrdered() = runBlocking {
        val host = Host()
        val saved = saved()
        assertThat(NativeTypeScriptSparseV5FramedPlanner.acceptsSettings(saved)).isFalse()
        val result = planner(host).planJsonCsv(request(), saved, registry())
        assertThat(host.frames.map { it.first }).containsExactly(PLAN, DISPOSE).inOrder()
        assertThat(host.frames.last().second).isEmpty()
        val requestBytes = Base64.getDecoder().decode(host.frames.first().second)
        assertThat(Base64.getEncoder().encodeToString(requestBytes)).isEqualTo(host.frames.first().second)
        assertThat(requestBytes.size).isAtMost(2048)
        assertThat(requestBytes.decodeToString()).isEqualTo(typedFixture().getValue("typed_request_utf8").jsonPrimitive.content)
        assertThat(result.requestId).isEqualTo(IDS.requestId)
        assertThat(result.sessionId).isEqualTo(IDS.sessionId)
        assertThat(result.totalByteCount.toLong()).isEqualTo(336L)
        assertThat(result.items.map { it.relativePath }).containsExactly("health/2026-03-15.json", "health/2026-03-15.csv").inOrder()
        assertThat(result.items.map { it.content.size }).containsExactly(197, 139).inOrder()
        val prior = nativePlan().getValue("items").jsonArray
        result.items.zip(prior).forEach { (actual, expected) ->
            val item = expected.jsonObject
            assertThat(actual.artifactId).isEqualTo(item.getValue("artifact_id").jsonPrimitive.content)
            assertThat(actual.mediaType).isEqualTo(item.getValue("media_type").jsonPrimitive.content)
            assertThat(actual.writeMode).isEqualTo(ExportArtifactWriteMode.overwrite)
            assertThat(actual.sha256).isEqualTo(item.getValue("sha256").jsonPrimitive.content)
            assertThat(actual.content.toList()).isEqualTo(Base64.getDecoder()
                .decode(item.getValue("content_base64").jsonPrimitive.content).toList())
        }
        assertThat(host.cancelled).isEqualTo(0)
        assertThat(host.closed).isEqualTo(1)
    }

    @Test fun nonexactSavedSettingsRequestOrRegistryRefusesBeforeHost() = runBlocking {
        var allocations = 0
        val planner = NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory {
            allocations++
            error("unexpected host")
        })
        val pair = saved()
        for (denied in listOf(
            pair.copy(exportFormats = setOf(ExportFormat.JSON)),
            pair.copy(exportFormats = setOf(ExportFormat.CSV, ExportFormat.JSON)),
            pair.copy(exportFormats = setOf(ExportFormat.JSON, ExportFormat.CSV, ExportFormat.MARKDOWN)),
            pair.copy(writeMode = WriteMode.APPEND),
            pair.copy(executionEngineAuthorityIsFrozen = true),
            pair.copy(executionSleepCaptureContext = CLOCK),
        )) {
            assertFailure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { planner.planJsonCsv(request(), denied, registry()) }
        }
        for (denied in listOf(
            request(settings = pair.copy(exportFormats = setOf(ExportFormat.JSON))),
            request(pin = testPin(ExportEngineMode.shadow, AndroidExportProfile.android_analytical_v5).copy(ianaTimeZone = "UTC")),
            request(clock = CLOCK.copy(zoneId = ZoneId.of("America/Los_Angeles"))),
            request(data = HealthData(DATE, activity = ActivityData(steps = 0))),
        )) {
            assertFailure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { planner.planJsonCsv(denied, pair, registry()) }
        }
        assertFailure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) {
            planner.planJsonCsv(request(), pair, registry().copy(registrySha256 = "0".repeat(64)))
        }
        assertFailure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED) { planner.plan(request(), pair, registry()) }
        assertThat(allocations).isEqualTo(0)
    }

    @Test fun reorderedPartialOrNoncanonicalChunksAndWrongTypedCsvRefuse() = runBlocking {
        val good = response()
        val original = good.getValue("result").jsonObject.getValue("chunksBase64").jsonArray
        val csv = Base64.getDecoder().decode(original[1].jsonPrimitive.content).decodeToString()
        val wrong = Base64.getEncoder().encodeToString(csv.replace(",1234,", ",1235,").encodeToByteArray())
        for (chunks in listOf(JsonArray(original.reversed()), JsonArray(listOf(original[0])),
            JsonArray(listOf(original[0], JsonPrimitive(original[1].jsonPrimitive.content + "\n"))),
            JsonArray(listOf(original[0], JsonPrimitive(wrong))))) {
            val host = Host(answer = edited(good, "chunksBase64", chunks).toString())
            assertFailure(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE) { planner(host).planJsonCsv(request(), saved(), registry()) }
            assertRetired(host, PLAN)
        }
        val host = Host(answer = " ".repeat(2048) + good)
        assertFailure(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE) { planner(host).planJsonCsv(request(), saved(), registry()) }
        assertRetired(host, PLAN)
    }

    @Test fun nativeConstructorsRefuseDigestOrIdentityMismatchAndNoPartialPlan() = runBlocking {
        val good = response()
        val result = good.getValue("result").jsonObject
        val plan = result.getValue("plan").jsonObject
        val items = plan.getValue("items").jsonArray
        for (field in listOf("sha256", "artifact_id")) {
            val changedItem = JsonObject(items[1].jsonObject + (field to JsonPrimitive("0".repeat(64))))
            val changedPlan = JsonObject(plan + ("items" to JsonArray(listOf(items[0], changedItem))))
            val host = Host(answer = edited(good, "plan", changedPlan).toString())
            assertFailure(TypeScriptDailyShadowFailureReason.INVALID_PLAN) { planner(host).planJsonCsv(request(), saved(), registry()) }
            assertRetired(host, PLAN)
        }
    }

    @Test fun disposalFailureAndCancellationExposeNoPlanAndSendNoFurtherFrame() = runBlocking {
        val dispose = Host(disposal = """{"ok":true,"result":false}""")
        assertFailure(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE) { planner(dispose).planJsonCsv(request(), saved(), registry()) }
        assertRetired(dispose, PLAN, DISPOSE)
        val cancelled = Host(cancellation = CancellationException("synthetic"))
        val failure = runCatching { planner(cancelled).planJsonCsv(request(), saved(), registry()) }.exceptionOrNull()
        assertThat(failure).isInstanceOf(CancellationException::class.java)
        assertRetired(cancelled, PLAN)
    }

    private class Host(
        private val answer: String = response().toString(),
        private val disposal: String = """{"ok":true,"result":null}""",
        private val cancellation: CancellationException? = null,
    ) : TypeScriptDailyShadowHostClient {
        val frames = mutableListOf<Pair<String, String>>()
        var cancelled = 0
        var closed = 0
        override fun execute(controlJSON: String, chunkBase64: String): String {
            frames += controlJSON to chunkBase64
            if (controlJSON == DISPOSE) return disposal
            cancellation?.let { throw it }
            check(controlJSON == PLAN)
            return answer
        }
        override fun cancel() { cancelled++ }
        override fun close() { closed++ }
    }

    private fun planner(host: Host) = NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory { host })

    private suspend fun assertFailure(reason: TypeScriptDailyShadowFailureReason, call: suspend () -> ExportArtifactPlan) {
        val result = runCatching { call() }.exceptionOrNull()
        assertThat((result as TypeScriptDailyShadowException).reason).isEqualTo(reason)
    }

    private fun assertRetired(host: Host, vararg expected: String) {
        assertThat(host.frames.map { it.first }).containsExactlyElementsIn(expected.toList()).inOrder()
        assertThat(host.cancelled).isEqualTo(1)
        assertThat(host.closed).isEqualTo(1)
    }

    private fun registry(): CoreMetricRegistrySnapshot = testRegistry(AndroidExportProfile.android_analytical_v5)
        .copy(registrySha256 = NativeTypeScriptSparseV5FramedPlanner.REGISTRY)

    private fun saved() = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON, ExportFormat.CSV),
        formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL))

    private fun request(
        settings: ExportSettings = saved(), pin: ExportEnginePin? = null,
        clock: AndroidCaptureContext = CLOCK, data: HealthData = HealthData(DATE, activity = ActivityData(steps = 1234)),
    ) = FrozenDailyAggregateExportRequest.capture(data,
        settings.copy(executionEnginePin = pin, executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true),
        AndroidExportProfile.android_analytical_v5, ExportEngineMode.shadow, IDS)

    companion object {
        private val DATE = LocalDate.of(2026, 3, 15)
        private val CLOCK = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)
        private val IDS = DailyAggregateExportIds("synthetic-fresh-v5-imperial-steps-json-csv", "synthetic-fresh-v5-imperial-steps-json-csv-session")
        private const val PLAN = "{\"version\":1,\"op\":\"planSparseV5JsonCsv\"}"
        private const val DISPOSE = "{\"version\":1,\"op\":\"disposeSession\"}"

        private fun nativePlan(): JsonObject {
            val raw = requireNotNull(NativeTypeScriptSparseV5JsonCsvFramedPlannerTest::class.java.getResourceAsStream(
                "/export-contract/android-v5-sparse-steps-json-csv-native-plan-v1.json")).use { it.readBytes() }
            check(raw.size == 1298 && sha256Hex(raw) == "c9192b91b085a6b777381426a8906be7d45e70e09362555b55b5d55a75cf2d16")
            return Json.parseToJsonElement(raw.decodeToString()).jsonObject
        }

        private fun typedFixture(): JsonObject {
            val file = TypeScriptDailyShadowTestSupport.root().resolve(
                "packages/healthmd-typescript/tests/fixtures/android-v5-sparse-steps-json-csv-plan-oracle-v1.json")
            val raw = Files.readAllBytes(file)
            check(sha256Hex(raw) == "2753f4ecfe1198cff9dc3ea4feb5bf8bdbe6a5d5c79a4ffe275ed457163de850")
            return Json.parseToJsonElement(raw.decodeToString()).jsonObject
        }

        private fun response(): JsonObject {
            val plan = nativePlan()
            val items = plan.getValue("items").jsonArray.map { it.jsonObject }
            val metadata = JsonObject(plan + ("items" to JsonArray(items.map { JsonObject(it - "content_base64") })))
            return buildJsonObject {
                put("ok", true)
                put("result", buildJsonObject {
                    put("plan", metadata)
                    put("chunksBase64", JsonArray(items.map { it.getValue("content_base64") }))
                })
            }
        }

        private fun edited(envelope: JsonObject, key: String, value: JsonElement): JsonObject =
            JsonObject(envelope + ("result" to JsonObject(envelope.getValue("result").jsonObject + (key to value))))
    }
}
