package com.healthmd.sharedsetup

import android.content.Context
import android.util.Log
import com.healthmd.BuildConfig
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostClient
import com.healthmd.domain.exportengine.TypeScriptDailyShadowHostFactory
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

internal fun interface SharedSetupPreviewObservation {
    fun submit(bytes: ByteArray, plan: SharedSetupV2ImportPlan)
}

internal enum class SharedSetupPreviewOutcome { MATCHED, DIFFERED, UNAVAILABLE }

internal fun nativeSyntheticSharedSetupPreviewObservation(
    context: Context,
    report: (SharedSetupPreviewOutcome) -> Unit = { Log.d("HealthMdSharedSetup", it.name) },
): SharedSetupPreviewObservation? {
    if (!BuildConfig.SYNTHETIC_SHARED_SETUP_PREVIEW) return null
    val applicationContext = context.applicationContext
    return SyntheticSharedSetupPreviewObserver(
        CoroutineScope(SupervisorJob() + Dispatchers.Default),
        TypeScriptDailyShadowHostFactory {
            val host = HealthMdDailyShadowHost.forSharedSetupPreviewComparison(applicationContext)
            object : TypeScriptDailyShadowHostClient {
                override fun execute(controlJSON: String, chunkBase64: String): String = host.execute(controlJSON, chunkBase64)
                override fun cancel() = host.cancel()
                override fun close() = host.close()
            }
        },
        report,
    )
}

/** One best-effort observation of an exact public test fixture, off the caller's preview path. */
internal class SyntheticSharedSetupPreviewObserver(
    private val scope: CoroutineScope,
    private val hostFactory: TypeScriptDailyShadowHostFactory,
    private val report: (SharedSetupPreviewOutcome) -> Unit,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
) : SharedSetupPreviewObservation {
    private val inFlight = AtomicBoolean()

    override fun submit(bytes: ByteArray, plan: SharedSetupV2ImportPlan) {
        if (bytes.size !in 1..maximumDocumentBytes || !inFlight.compareAndSet(false, true)) return
        val snapshot = bytes.copyOf()
        scope.launch {
            val digest = MessageDigest.getInstance("SHA-256").digest(snapshot)
                .joinToString("") { "%02x".format(it.toInt() and 255) }
            if (digest !in syntheticFixtures) return@launch
            val outcome = try {
                runInterruptible(dispatcher) {
                    hostFactory.create().use { host ->
                        if (compare(host, snapshot, plan)) SharedSetupPreviewOutcome.MATCHED
                        else SharedSetupPreviewOutcome.DIFFERED
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                SharedSetupPreviewOutcome.UNAVAILABLE
            } catch (_: LinkageError) {
                SharedSetupPreviewOutcome.UNAVAILABLE
            }
            report(outcome)
        }.invokeOnCompletion { inFlight.set(false) }
    }

    private fun compare(
        host: TypeScriptDailyShadowHostClient, bytes: ByteArray, plan: SharedSetupV2ImportPlan,
    ): Boolean {
        val accepted = buildJsonObject { put("ok", true) }
        if (exchange(host, "open") { put("length", bytes.size) } != accepted) return false
        val encoder = Base64.getEncoder()
        for (offset in bytes.indices step chunkBytes) {
            val chunk = encoder.encodeToString(bytes.copyOfRange(offset, minOf(offset + chunkBytes, bytes.size)))
            if (exchange(host, "append", chunk) { put("offset", offset) } != accepted) return false
        }
        val expected = buildJsonObject {
            put("ok", true)
            put("activeBundleId", plan.activeProfile)
            put("profileCount", plan.profiles.size)
        }
        if (exchange(host, "finish") != expected) return false
        return plan.profiles.withIndex().all { (index, profile) ->
            exchange(host, "profile") { put("index", index) } == previewFacts(profile)
        }
    }

    private fun exchange(
        host: TypeScriptDailyShadowHostClient, phase: String, chunk: String = "",
        fields: JsonObjectBuilder.() -> Unit = {},
    ): JsonObject {
        val control = buildJsonObject {
            put("operation", "preview")
            put("phase", phase)
            fields()
        }
        return Json.parseToJsonElement(host.execute(control.toString(), chunk)).jsonObject.getValue("result").jsonObject
    }

    private fun previewFacts(profile: SharedSetupV2ProfileImportPlan): JsonObject = buildJsonObject {
        put("ok", true)
        put("bundleId", profile.bundleId)
        put("name", profile.name)
        put("supportedMetricIds", JsonArray(profile.supportedMetricIds.map(::JsonPrimitive)))
        put("unavailableMetricIds", JsonArray(profile.unavailableMetricIds.map(::JsonPrimitive)))
        put("destinationKind", profile.destinationIntent.source.kind)
        val destination = profile.compatibility.single { it.field == "${profile.bundleId}.destination" }
        put("destinationKindIsSupported", destination.status != SharedSetupV2CompatibilityStatus.UNSUPPORTED)
        put("hasSchedule", profile.scheduleIntent != null)
        put("hasAppleExtension", profile.preservedAppleExtension != null)
        put("hasAndroidExtension", profile.source.platformExtensions.android != null)
    }

    private companion object {
        const val maximumDocumentBytes = 4 * 1024 * 1024
        const val chunkBytes = 64 * 1024
        // The frozen Android fixture, Apple fixture, and exact 4 MiB whitespace-padded Apple fixture.
        val syntheticFixtures = setOf(
            "1072b48321ec8a3a19c3dfd900108bac0527df62c57d0fd326ca82488ded72d0",
            "51c4151a040f487cc1f1b1fff1fa9cd0dc7891babf1395d5e1c5ade58e7807c0",
            "0b6c63aaf40c6c0a3fa817cbe000e9dc4aaf57a41f8aaa5f8091dcb8a5564d18",
        )
    }
}
