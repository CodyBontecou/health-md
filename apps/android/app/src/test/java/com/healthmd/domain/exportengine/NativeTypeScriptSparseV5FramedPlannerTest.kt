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

/** Codec/lifecycle tests only; actual framed Node+native owner/JNI proof remains separate. */
class NativeTypeScriptSparseV5FramedPlannerTest {
    @Test fun nativeTypedIngressAndReturnedPlanMatchTheFrozenSparseOracle() = runBlocking {
        val fixture = fixture()
        val host = Host(fixture)
        val request = request()
        val plan = NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory { host })
            .plan(request, saved(), registry())
        assertThat(host.frames.map { it.first }).containsExactly(
            "{\"version\":1,\"op\":\"planSparseV5\"}", "{\"version\":1,\"op\":\"disposeSession\"}").inOrder()
        val upload = Base64.getDecoder().decode(host.frames.first().second)
        assertThat(Base64.getEncoder().encodeToString(upload)).isEqualTo(host.frames.first().second)
        assertThat(upload.size).isAtMost(2048)
        assertThat(upload.decodeToString())
            .isEqualTo(fixture.getValue("typed_request_utf8").jsonPrimitive.content)
        val expected = Json.parseToJsonElement(fixture.getValue("expected_plan_utf8").jsonPrimitive.content).jsonObject
        val item = expected.getValue("items").jsonArray.single().jsonObject
        assertThat(plan.profile).isEqualTo(AndroidExportProfile.android_analytical_v5)
        assertThat(plan.items.single().artifactId).isEqualTo(item.getValue("artifact_id").jsonPrimitive.content)
        assertThat(plan.items.single().relativePath).isEqualTo(item.getValue("relative_path").jsonPrimitive.content)
        assertThat(plan.items.single().content.toList()).isEqualTo(
            Base64.getDecoder().decode(item.getValue("content_base64").jsonPrimitive.content).toList())
        assertThat(host.cancel).isEqualTo(0)
        assertThat(host.closed).isEqualTo(1)
    }

    @Test fun pinsNondefaultSavedSettingsAndNonSparseDataRefuseBeforeHostCreation() = runBlocking {
        var creates = 0
        val planner = NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory { creates++; error("Must not create") })
        val candidates = listOf(
            request(pin = testPin(ExportEngineMode.shadow, AndroidExportProfile.android_analytical_v5).copy(ianaTimeZone = "UTC")) to saved(),
            request() to saved().copy(writeMode = WriteMode.APPEND),
            request(data = HealthData(LocalDate.of(2026, 3, 15), activity = ActivityData(steps = 1234),
                body = com.healthmd.domain.model.BodyData(weight = 72.5))) to saved(),
            request() to saved().copy(executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS)),
        )
        for ((request, settings) in candidates) {
            val failure = runCatching { planner.plan(request, settings, registry()) }.exceptionOrNull()
            assertThat((failure as TypeScriptDailyShadowException).reason).isEqualTo(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
        }
        assertThat(creates).isEqualTo(0)
    }

    @Test fun invalidDigestCancelsAndClosesWithoutDisposalOrFallback() = runBlocking {
        val host = Host(fixture(), corruptDigest = true)
        val failure = runCatching {
            NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory { host }).plan(request(), saved(), registry())
        }.exceptionOrNull()
        assertThat((failure as TypeScriptDailyShadowException).reason).isEqualTo(TypeScriptDailyShadowFailureReason.INVALID_PLAN)
        assertThat(host.frames).hasSize(1)
        assertThat(host.cancel).isEqualTo(1)
        assertThat(host.closed).isEqualTo(1)
    }

    @Test fun childCancellationIsPreservedAndOwnedHostRetiredOnce() = runBlocking {
        val cancelled = CancellationException("synthetic")
        val host = Host(fixture(), failure = cancelled)
        val caught = runCatching {
            NativeTypeScriptSparseV5FramedPlanner(TypeScriptDailyShadowHostFactory { host }).plan(request(), saved(), registry())
        }.exceptionOrNull()
        assertThat(caught).isInstanceOf(CancellationException::class.java)
        assertThat(host.cancel).isEqualTo(1)
        assertThat(host.closed).isEqualTo(1)
    }

    private class Host(fixture: JsonObject, private val corruptDigest: Boolean = false,
        private val failure: RuntimeException? = null) : TypeScriptDailyShadowHostClient {
        val frames = mutableListOf<Pair<String, String>>()
        var cancel = 0
        var closed = 0
        private val expected = Json.parseToJsonElement(fixture.getValue("expected_plan_utf8").jsonPrimitive.content).jsonObject
        override fun execute(controlJSON: String, chunkBase64: String): String {
            frames += controlJSON to chunkBase64
            failure?.let { throw it }
            if (controlJSON == "{\"version\":1,\"op\":\"disposeSession\"}") return "{\"ok\":true,\"result\":null}"
            val item = expected.getValue("items").jsonArray.single().jsonObject
            val metadataItem = JsonObject(item.filterKeys { it != "content_base64" }.toMutableMap().also {
                if (corruptDigest) it["sha256"] = JsonPrimitive("0".repeat(64))
            })
            val metadata = JsonObject(expected.toMutableMap().also { it["items"] = JsonArray(listOf(metadataItem)) })
            return buildJsonObject {
                put("ok", true)
                put("result", buildJsonObject { put("plan", metadata); put("chunkBase64", item.getValue("content_base64")) })
            }.toString()
        }
        override fun cancel() { cancel++ }
        override fun close() { closed++ }
    }
    private fun saved() = ExportSettings(exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
        formatCustomization = FormatCustomization.analyticalDefault().copy(unitPreference = UnitPreference.IMPERIAL))
    private fun request(pin: ExportEnginePin? = null,
        data: HealthData = HealthData(LocalDate.of(2026, 3, 15), activity = ActivityData(steps = 1234))) =
        FrozenDailyAggregateExportRequest.capture(data, saved().copy(executionEnginePin = pin,
            executionSleepCaptureContext = AndroidCaptureContext(ZoneId.of("UTC"), SleepDayAttribution.NIGHT_BEGINS),
            executionSleepCaptureAuthorityIsFrozen = true), AndroidExportProfile.android_analytical_v5, ExportEngineMode.shadow,
            DailyAggregateExportIds("synthetic-fresh-v5-imperial-steps", "synthetic-fresh-v5-imperial-steps-session"))
    private fun registry(): CoreMetricRegistrySnapshot = testRegistry(AndroidExportProfile.android_analytical_v5)
        .copy(registrySha256 = "56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99")
    private fun fixture(): JsonObject {
        val path = TypeScriptDailyShadowTestSupport.root().resolve(
            "packages/healthmd-typescript/tests/fixtures/android-v5-sparse-steps-json-plan-oracle-v1.json")
        val bytes = Files.readAllBytes(path)
        check(bytes.size == 1808 && sha256Hex(bytes) == "af7a8ef6331fb059b91f4a5f33726c64dd1fd69c35a51e0e8b96e0a6643ac5bc")
        return Json.parseToJsonElement(bytes.decodeToString()).jsonObject
    }
}
