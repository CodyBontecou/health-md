package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.sharedsetup.AndroidSharedSetupMetricRegistry
import com.healthmd.sharedsetup.SharedSetupPreviewOutcome
import com.healthmd.sharedsetup.SharedSetupService
import com.healthmd.sharedsetup.SharedSetupV2CompatibilityStatus
import com.healthmd.sharedsetup.nativeSyntheticSharedSetupPreviewObservation
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SharedSetupPreviewHermesTest {
    @Test fun comparesOrdinaryNativePreviewThroughPackagedHermes() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.PACKAGE, context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        val service = SharedSetupService()
        val apple = context.assets.open("apple-shared-setup-v2.json").use { it.readBytes() }
        val android = context.assets.open("android-shared-setup-v2.json").use { it.readBytes() }

        if (context.assets.list("")!!.contains("healthmd-shared-setup-preview.android.js")) {
            for (fixture in listOf(apple, android)) {
                val observed = CompletableDeferred<SharedSetupPreviewOutcome>()
                val observer = requireNotNull(nativeSyntheticSharedSetupPreviewObservation(context) { observed.complete(it) })
                val observedService = SharedSetupService(AndroidSharedSetupMetricRegistry(), observer)
                assertEquals(service.previewVersioned(fixture).getOrThrow(), observedService.previewVersioned(fixture).getOrThrow())
                assertEquals(SharedSetupPreviewOutcome.MATCHED, withTimeout(30_000) { observed.await() })
            }
        }

        // Reuse the packaged test host without exposing a production asset selector.
        val constructor = HealthMdDailyShadowHost::class.java.getDeclaredConstructor(Context::class.java, String::class.java)
        constructor.isAccessible = true
        constructor.newInstance(context, "assets://healthmd-shared-setup-candidate.android.js").use { host ->
            val boundary = ByteArray(maximumDocumentBytes) { ' '.code.toByte() }.also { apple.copyInto(it) }
            for (input in listOf(apple, android, boundary)) {
                val preserved = input.copyOf()
                val native = service.previewVersioned(input).getOrThrow()
                val preview = upload(host, input)
                assertTrue(preview.getBoolean("ok"))
                assertEquals(native.activeProfile, preview.getString("activeBundleId"))
                assertEquals(native.profiles.size, preview.getInt("profileCount"))
                native.profiles.forEachIndexed { index, profile ->
                    val observed = exchange(host, "profile") { put("index", index) }
                    assertTrue(observed.getBoolean("ok"))
                    assertEquals(profile.bundleId, observed.getString("bundleId"))
                    assertEquals(profile.name, observed.getString("name"))
                    assertEquals(profile.supportedMetricIds, strings(observed, "supportedMetricIds"))
                    assertEquals(profile.unavailableMetricIds, strings(observed, "unavailableMetricIds"))
                    assertEquals(profile.destinationIntent.source.kind, observed.getString("destinationKind"))
                    assertTrue(profile.destinationIntent.requiresLocalRebinding)
                    val destination = profile.compatibility.single { it.field == "${profile.bundleId}.destination" }
                    assertEquals(destination.status != SharedSetupV2CompatibilityStatus.UNSUPPORTED,
                        observed.getBoolean("destinationKindIsSupported"))
                    assertEquals(profile.scheduleIntent != null, observed.getBoolean("hasSchedule"))
                    profile.scheduleIntent?.let { assertFalse(it.importedEnabled) }
                    assertEquals(profile.preservedAppleExtension != null, observed.getBoolean("hasAppleExtension"))
                    assertEquals(profile.source.platformExtensions.android != null, observed.getBoolean("hasAndroidExtension"))
                }
                assertArrayEquals(preserved, input)
            }

            val legacy = """{"schema":"healthmd.shared_setup","schema_version":1}""".encodeToByteArray()
            assertTrue(service.previewVersioned(legacy).isFailure)
            assertEquals("unsupported_version", upload(host, legacy).getString("reason"))
            assertFalse(exchange(host, "profile") { put("index", 0) }.getBoolean("ok"))

            val aboveLimit = boundary.copyOf(maximumDocumentBytes + 1)
            aboveLimit[aboveLimit.lastIndex] = ' '.code.toByte()
            assertTrue(service.previewVersioned(aboveLimit).isFailure)
            assertEquals("too_large", upload(host, aboveLimit).getString("reason"))
            assertFalse(exchange(host, "profile") { put("index", 0) }.getBoolean("ok"))
        }
    }

    private fun upload(host: HealthMdDailyShadowHost, input: ByteArray): JSONObject {
        val opened = exchange(host, "open") { put("length", input.size) }
        if (!opened.getBoolean("ok")) return opened
        for (offset in input.indices step chunkBytes) {
            val chunk = input.copyOfRange(offset, minOf(input.size, offset + chunkBytes))
            assertTrue(exchange(host, "append", Base64.getEncoder().encodeToString(chunk)) {
                put("offset", offset)
            }.getBoolean("ok"))
        }
        return exchange(host, "finish")
    }

    private fun exchange(
        host: HealthMdDailyShadowHost, phase: String, chunk: String = "", fields: JSONObject.() -> Unit = {},
    ): JSONObject {
        val control = JSONObject().put("operation", "preview").put("phase", phase).apply(fields)
        return JSONObject(host.execute(control.toString(), chunk)).getJSONObject("result")
    }

    private fun strings(value: JSONObject, key: String): List<String> =
        value.getJSONArray(key).let { rows -> (0 until rows.length()).map(rows::getString) }

    private companion object {
        const val maximumDocumentBytes = 4 * 1024 * 1024
        const val chunkBytes = 64 * 1024
    }
}
