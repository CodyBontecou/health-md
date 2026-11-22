package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.domain.model.ExportDetailChoice
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.TimestampedSample
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

fun interface AnalyticalV7PreviewObserver {
    suspend fun observe(data: HealthData, settings: ExportSettings, native: ExportPreviewDay)
}

internal object QualifiedAnalyticalV7PreviewShadow {
    private const val MAXIMUM_INPUT_BYTES = 16_384
    private val bodySettings = ExportSettings(
        exportFormat = ExportFormat.JSON,
        exportFormats = setOf(ExportFormat.JSON),
        includeMetadata = false,
        formatCustomization = FormatCustomization.analyticalDefault(),
    ).withDetailChoice(ExportDetailGroup.BODY, ExportDetailChoice.DETAILED)

    private val expansionSettings = bodySettings
        .withDetailChoice(ExportDetailGroup.ACTIVITY, ExportDetailChoice.DETAILED)
        .withDetailChoice(ExportDetailGroup.NUTRITION, ExportDetailChoice.DETAILED)

    private enum class Preview(val operation: String, val maximumOutputBytes: Int) {
        BODY("renderV7BodyPreview", 16_384),
        EXPANSION("renderV7ExpansionPreview", 32_768),
    }

    private class Owner(
        val data: HealthData?,
        val captured: ExportSettings?,
        val saved: ExportSettings? = null,
        val preview: Preview? = null,
    ) : AbstractCoroutineContextElement(Key) {
        val claimed = AtomicBoolean(false)
        companion object Key : CoroutineContext.Key<Owner>
    }

    enum class Comparison { MATCH, MISMATCH, FAILED }

    suspend fun <T> withFreshOwner(
        datesCount: Int,
        saved: ExportSettings,
        captured: ExportSettings,
        data: HealthData,
        block: suspend (HealthData) -> T,
    ): T {
        if (currentCoroutineContext()[Owner] != null) return withContext(Owner(null, null)) { block(data) }
        val clock = captured.executionSleepCaptureContext
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE || datesCount != 1 ||
            clock?.zoneId?.id != "UTC" || clock.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            clock.exportProfileID != null
        ) return block(data)

        val (configuration, preview) = when (saved) {
            bodySettings -> bodySettings to Preview.BODY
            expansionSettings -> expansionSettings to Preview.EXPANSION
            else -> return block(data)
        }
        if (captured != configuration.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true) ||
            !admits(data, preview)
        ) return block(data)
        val frozen = data.snapshot()
        return withContext(Owner(frozen, captured, configuration, preview)) { block(frozen) }
    }

    private fun admits(data: HealthData, preview: Preview): Boolean = when (preview) {
        Preview.BODY -> data.body.hasDetailExpansion && data == HealthData(data.date, body = data.body)
        Preview.EXPANSION ->
            (data.body.hasDetailExpansion || data.activity.hasDetailExpansion || data.nutrition.hydrationSamples.isNotEmpty()) &&
                data == HealthData(data.date, activity = data.activity, body = data.body, nutrition = data.nutrition)
    }

    private fun HealthData.snapshot(): HealthData = copy(
        activity = activity.copy(
            stepSamples = activity.stepSamples.snapshot(),
            activityIntensityEntries = activity.activityIntensityEntries.map { it.copy(metadata = it.metadata.toMap()) },
            activeCaloriesSamples = activity.activeCaloriesSamples.snapshot(),
            totalCaloriesSamples = activity.totalCaloriesSamples.snapshot(),
            distanceSamples = activity.distanceSamples.snapshot(),
            floorsSamples = activity.floorsSamples.snapshot(),
            elevationSamples = activity.elevationSamples.snapshot(),
        ),
        body = body.copy(
            weightSamples = body.weightSamples.snapshot(),
            heightSamples = body.heightSamples.snapshot(),
            bodyFatSamples = body.bodyFatSamples.snapshot(),
            leanBodyMassSamples = body.leanBodyMassSamples.snapshot(),
            boneMassSamples = body.boneMassSamples.snapshot(),
            bodyWaterMassSamples = body.bodyWaterMassSamples.snapshot(),
        ),
        nutrition = nutrition.copy(
            meals = nutrition.meals.map { it.copy(metadata = it.metadata.toMap()) },
            hydrationSamples = nutrition.hydrationSamples.snapshot(),
        ),
    )

    private fun List<TimestampedSample>.snapshot() =
        map { it.copy(metadata = it.metadata.toMap(), context = it.context.toMap()) }

    fun observer(
        hostFactory: TypeScriptDailyShadowHostFactory,
        evidence: (Comparison) -> Unit = {},
    ): AnalyticalV7PreviewObserver? {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return null
        return AnalyticalV7PreviewObserver { data, settings, native ->
            val owner = currentCoroutineContext()[Owner] ?: return@AnalyticalV7PreviewObserver
            val preview = owner.preview ?: return@AnalyticalV7PreviewObserver
            val file = native.files.singleOrNull() ?: return@AnalyticalV7PreviewObserver
            if (owner.data !== data || owner.captured != settings || native.date != data.date ||
                native.failureReason != null || native.issues.isNotEmpty() || native.sideEffects.isNotEmpty() ||
                file.format != ExportFormat.JSON || file.relativePath != "health/${data.date}.json" ||
                file.byteCount !in 1..preview.maximumOutputBytes || file.previewOmittedByteCount != 0 ||
                !owner.claimed.compareAndSet(false, true)
            ) return@AnalyticalV7PreviewObserver
            val comparison = try {
                val configuration = Json.encodeToString(ExportSettings.serializer(), checkNotNull(owner.saved)).encodeToByteArray()
                val capture = Json.encodeToString(HealthData.serializer(), data).encodeToByteArray()
                val incumbent = file.content.encodeToByteArray()
                require(incumbent.size == file.byteCount)
                if (render(hostFactory, preview, configuration, capture).contentEquals(incumbent)) Comparison.MATCH
                else Comparison.MISMATCH
            } catch (error: Throwable) {
                if (error.isFatalExportEngineFailure()) throw error
                currentCoroutineContext().ensureActive()
                Comparison.FAILED
            }
            currentCoroutineContext().ensureActive()
            try {
                evidence(comparison)
            } catch (error: Throwable) {
                if (error.isFatalExportEngineFailure()) throw error
                currentCoroutineContext().ensureActive()
            }
        }
    }

    private suspend fun render(
        factory: TypeScriptDailyShadowHostFactory,
        preview: Preview,
        settings: ByteArray,
        capture: ByteArray,
    ): ByteArray =
        runInterruptible(Dispatchers.Default) {
            require(settings.size in 1..MAXIMUM_INPUT_BYTES && capture.size in 1..MAXIMUM_INPUT_BYTES)
            val encoder = Base64.getEncoder()
            val host = factory.create()
            var completed = false
            try {
                val transport = NativeTypeScriptDailyShadowPlanner.Transport(host)
                check(transport.call("acceptV7BodyPreviewSettings", chunk = encoder.encodeToString(settings)) === JsonNull)
                val output = transport.call(preview.operation, chunk = encoder.encodeToString(capture)) as? JsonPrimitive
                check(output != null && output.isString && output.content.length <= (preview.maximumOutputBytes + 2) / 3 * 4)
                val bytes = Base64.getDecoder().decode(output.content)
                check(bytes.size in 1..preview.maximumOutputBytes && encoder.encodeToString(bytes) == output.content)
                check(transport.call("disposeSession") === JsonNull)
                completed = true
                bytes
            } finally {
                if (!completed) try { host.cancel() } catch (_: Exception) { /* Retain the comparison failure. */ }
                try { host.close() } catch (_: Exception) { /* The host owns terminal teardown. */ }
            }
        }

    fun hostFactory(context: Context): TypeScriptDailyShadowHostFactory = TypeScriptDailyShadowHostFactory {
        val host = HealthMdDailyShadowHost.forV7BodyPreviewComparison(context)
        object : TypeScriptDailyShadowHostClient {
            override fun execute(controlJSON: String, chunkBase64: String): String = host.execute(controlJSON, chunkBase64)
            override fun cancel() = host.cancel()
            override fun close() = host.close()
        }
    }

    fun productionObserver(context: Context): AnalyticalV7PreviewObserver? = observer(hostFactory(context))
}
