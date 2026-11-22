package com.healthmd.domain.exportengine

import android.content.Context
import com.healthmd.BuildConfig
import com.healthmd.domain.model.ExportDetailChoice
import com.healthmd.domain.model.ExportDetailGroup
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.TimestampedSample
import com.healthmd.domain.model.WriteMode
import com.healthmd.rawexport.allowsInteractiveRouteConsent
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
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

enum class AnalyticalV7FolderOperation { PREVIEW, WRITE }

fun interface AnalyticalV7FolderObserver {
    suspend fun observe(
        operation: AnalyticalV7FolderOperation,
        data: HealthData,
        settings: ExportSettings,
        files: List<ExportPreviewFile>,
        baseline: Map<ExportFormat, String?>?,
    )
}

internal object QualifiedAnalyticalV7FolderShadow {
    private const val MAXIMUM_INPUT_BYTES = 16_384
    private const val FRAME_BYTES = 65_536
    // Four compact Base64 files and the response keys fit the 96 KiB host envelope.
    private const val COMPACT_FOLDER_TOTAL_BYTES = 71_680
    const val MAXIMUM_FOLDER_FILE_BYTES = 262_144
    private const val MAXIMUM_FOLDER_TOTAL_BYTES = 524_288
    private const val MAXIMUM_FOLDER_CAPTURE_BYTES = 65_536
    private val bodySettings = ExportSettings(
        exportFormat = ExportFormat.JSON,
        exportFormats = setOf(ExportFormat.JSON),
        includeMetadata = false,
        formatCustomization = FormatCustomization.analyticalDefault(),
    ).withDetailChoice(ExportDetailGroup.BODY, ExportDetailChoice.DETAILED)

    private val expansionSettings = bodySettings
        .withDetailChoice(ExportDetailGroup.ACTIVITY, ExportDetailChoice.DETAILED)
        .withDetailChoice(ExportDetailGroup.NUTRITION, ExportDetailChoice.DETAILED)

    private val fourFormatSettings = expansionSettings.copy(exportFormats = Preview.FOUR_FORMATS.formats.toSet())
    private val fourFormatMetadataSettings = fourFormatSettings.copy(includeMetadata = true)
    private val heartVitalsSettings = fourFormatSettings
        .withDetailChoice(ExportDetailGroup.HEART, ExportDetailChoice.DETAILED)
        .withDetailChoice(ExportDetailGroup.VITALS, ExportDetailChoice.DETAILED)
    private val heartVitalsMetadataSettings = heartVitalsSettings.copy(includeMetadata = true)

    private val sleepMobilitySettings = heartVitalsSettings
        .withDetailChoice(ExportDetailGroup.SLEEP, ExportDetailChoice.DETAILED)
        .withDetailChoice(ExportDetailGroup.MOBILITY, ExportDetailChoice.DETAILED)
    private val sleepMobilityMetadataSettings = sleepMobilitySettings.copy(includeMetadata = true)

    private val reproductiveMindfulnessSettings = sleepMobilitySettings
        .withDetailChoice(ExportDetailGroup.REPRODUCTIVE_HEALTH, ExportDetailChoice.DETAILED)
        .withDetailChoice(ExportDetailGroup.MINDFULNESS, ExportDetailChoice.DETAILED)
    private val reproductiveMindfulnessMetadataSettings = reproductiveMindfulnessSettings.copy(includeMetadata = true)

    private val detailedSettings = reproductiveMindfulnessSettings
        .withDetailChoice(ExportDetailGroup.WORKOUTS, ExportDetailChoice.DETAILED)
    private val detailedMetadataSettings = detailedSettings.copy(includeMetadata = true)

    private enum class Preview(
        val operation: String,
        val maximumOutputBytes: Int,
        val formats: List<ExportFormat> = listOf(ExportFormat.JSON),
    ) {
        BODY("renderV7BodyPreview", 16_384),
        EXPANSION("renderV7ExpansionPreview", 32_768),
        FOUR_FORMATS(
            "renderV7FourFormatPreview", MAXIMUM_FOLDER_FILE_BYTES,
            listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV),
        ),
    }

    private fun ExportFormat.previewKey(): String = when (this) {
        ExportFormat.MARKDOWN -> "markdown"
        ExportFormat.OBSIDIAN_BASES -> "bases"
        ExportFormat.JSON -> "json"
        ExportFormat.CSV -> "csv"
    }

    private class Owner(
        val data: HealthData?,
        val captured: ExportSettings?,
        val saved: ExportSettings? = null,
        val preview: Preview? = null,
        val operation: AnalyticalV7FolderOperation? = null,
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
        operation: AnalyticalV7FolderOperation = AnalyticalV7FolderOperation.PREVIEW,
        block: suspend (HealthData) -> T,
    ): T {
        if (currentCoroutineContext()[Owner] != null) return withContext(Owner(null, null)) { block(data) }
        val clock = captured.executionSleepCaptureContext
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE || datesCount != 1 ||
            clock?.zoneId?.id != "UTC" || clock.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
            clock.exportProfileID != null
        ) return block(data)

        val formatSettings = saved.copy(writeMode = WriteMode.OVERWRITE)
        val preview = when (formatSettings) {
            bodySettings -> Preview.BODY
            expansionSettings -> Preview.EXPANSION
            fourFormatSettings, fourFormatMetadataSettings, heartVitalsSettings, heartVitalsMetadataSettings,
            sleepMobilitySettings, sleepMobilityMetadataSettings,
            reproductiveMindfulnessSettings, reproductiveMindfulnessMetadataSettings,
            detailedSettings, detailedMetadataSettings -> Preview.FOUR_FORMATS
            else -> return block(data)
        }
        if (preview != Preview.FOUR_FORMATS &&
            (saved.writeMode != WriteMode.OVERWRITE || operation == AnalyticalV7FolderOperation.WRITE)
        ) return block(data)
        if (operation == AnalyticalV7FolderOperation.WRITE && !currentCoroutineContext().allowsInteractiveRouteConsent()) return block(data)
        if (captured != saved.copy(executionSleepCaptureContext = clock, executionSleepCaptureAuthorityIsFrozen = true) ||
            !admits(data, preview, formatSettings)
        ) return block(data)
        val frozen = data.snapshot()
        return withContext(Owner(frozen, captured, saved, preview, operation)) { block(frozen) }
    }

    suspend fun ownsWrite(data: HealthData, settings: ExportSettings): Boolean {
        val owner = currentCoroutineContext()[Owner] ?: return false
        return owner.operation == AnalyticalV7FolderOperation.WRITE && owner.data === data && owner.captured == settings
    }

    suspend fun ownsDestinationPreview(data: HealthData, settings: ExportSettings): Boolean {
        val owner = currentCoroutineContext()[Owner] ?: return false
        return owner.operation == AnalyticalV7FolderOperation.PREVIEW && owner.data === data &&
            owner.captured == settings && settings.writeMode != WriteMode.OVERWRITE
    }

    private fun admits(
        data: HealthData,
        preview: Preview,
        admittedSettings: ExportSettings,
    ): Boolean = when (preview) {
        Preview.BODY -> data.body.hasDetailExpansion && data == HealthData(data.date, body = data.body)
        Preview.EXPANSION, Preview.FOUR_FORMATS -> {
            fun allows(group: ExportDetailGroup) = group.wireId in admittedSettings.detailOverrides
            val base = HealthData(data.date, activity = data.activity, body = data.body, nutrition = data.nutrition)
            val detailed = allows(ExportDetailGroup.WORKOUTS)
            val admitted = base.copy(
                heart = if (allows(ExportDetailGroup.HEART)) data.heart else base.heart,
                vitals = if (allows(ExportDetailGroup.VITALS)) data.vitals else base.vitals,
                sleep = if (allows(ExportDetailGroup.SLEEP)) data.sleep else base.sleep,
                mobility = if (allows(ExportDetailGroup.MOBILITY)) data.mobility else base.mobility,
                reproductiveHealth = if (allows(ExportDetailGroup.REPRODUCTIVE_HEALTH)) data.reproductiveHealth else base.reproductiveHealth,
                mindfulness = if (allows(ExportDetailGroup.MINDFULNESS)) data.mindfulness else base.mindfulness,
                workouts = if (detailed) data.workouts else base.workouts,
                plannedWorkouts = if (detailed) data.plannedWorkouts else base.plannedWorkouts,
                medicalResources = if (detailed) data.medicalResources else base.medicalResources,
                compatibilityProvenance = if (detailed) data.compatibilityProvenance else base.compatibilityProvenance,
            )
            (data.body.hasDetailExpansion || data.activity.hasDetailExpansion || data.nutrition.hydrationSamples.isNotEmpty()) &&
                data == admitted
        }
    }

    private fun HealthData.snapshot(): HealthData = copy(
        sleep = sleep.copy(
            stages = sleep.stages.toList(),
            sessions = sleep.sessions.map { it.copy(metadata = it.metadata.toMap()) },
        ),
        reproductiveHealth = reproductiveHealth.copy(
            menstruationPeriods = reproductiveHealth.menstruationPeriods.map { it.copy(metadata = it.metadata.toMap()) },
        ),
        mindfulness = mindfulness.copy(
            sessions = mindfulness.sessions.map { it.copy(metadata = it.metadata.toMap()) },
        ),
        activity = activity.copy(
            stepSamples = activity.stepSamples.snapshot(),
            activityIntensityEntries = activity.activityIntensityEntries.map { it.copy(metadata = it.metadata.toMap()) },
            activeCaloriesSamples = activity.activeCaloriesSamples.snapshot(),
            totalCaloriesSamples = activity.totalCaloriesSamples.snapshot(),
            distanceSamples = activity.distanceSamples.snapshot(),
            floorsSamples = activity.floorsSamples.snapshot(),
            elevationSamples = activity.elevationSamples.snapshot(),
        ),
        heart = heart.copy(samples = heart.samples.snapshot(), hrvSamples = heart.hrvSamples.snapshot()),
        vitals = vitals.copy(
            bloodOxygenSamples = vitals.bloodOxygenSamples.snapshot(),
            bloodPressureSamples = vitals.bloodPressureSamples.map { it.copy(metadata = it.metadata.toMap()) },
            bloodGlucoseSamples = vitals.bloodGlucoseSamples.snapshot(),
            respiratoryRateSamples = vitals.respiratoryRateSamples.snapshot(),
            bodyTemperatureSamples = vitals.bodyTemperatureSamples.snapshot(),
            basalBodyTemperatureSamples = vitals.basalBodyTemperatureSamples.snapshot(),
            skinTemperatureDeltas = vitals.skinTemperatureDeltas.snapshot(),
        ),
        body = body.copy(
            weightSamples = body.weightSamples.snapshot(),
            heightSamples = body.heightSamples.snapshot(),
            bodyFatSamples = body.bodyFatSamples.snapshot(),
            leanBodyMassSamples = body.leanBodyMassSamples.snapshot(),
            boneMassSamples = body.boneMassSamples.snapshot(),
            bodyWaterMassSamples = body.bodyWaterMassSamples.snapshot(),
        ),
        workouts = workouts.map {
            it.copy(
                metadata = it.metadata.toMap(),
                laps = it.laps.toList(),
                splits = it.splits.toList(),
                segments = it.segments.toList(),
                route = it.route.toList(),
                heartRateSamples = it.heartRateSamples.snapshot(),
                speedSamples = it.speedSamples.snapshot(),
                cyclingCadenceSamples = it.cyclingCadenceSamples.snapshot(),
                stepsCadenceSamples = it.stepsCadenceSamples.snapshot(),
                powerSamples = it.powerSamples.snapshot(),
                elevationSamples = it.elevationSamples.snapshot(),
                correlatedSourceIds = it.correlatedSourceIds.mapValues { (_, ids) -> ids.toList() },
            )
        },
        plannedWorkouts = plannedWorkouts.map {
            it.copy(metadata = it.metadata.toMap(), blockDescriptions = it.blockDescriptions.toList())
        },
        medicalResources = medicalResources.copy(
            resources = medicalResources.resources.toList(),
            countsByType = medicalResources.countsByType.toMap(),
        ),
        compatibilityProvenance = compatibilityProvenance?.let { provenance ->
            provenance.copy(
                providerIdsAttempted = provenance.providerIdsAttempted.toList(),
                providerIdsSucceeded = provenance.providerIdsSucceeded.toList(),
                providerFailures = provenance.providerFailures.toList(),
                categorySelections = provenance.categorySelections.map {
                    it.copy(omittedOverlappingProviderIds = it.omittedOverlappingProviderIds.toList())
                },
                workoutDetailSources = provenance.workoutDetailSources.map {
                    it.copy(sourceIdsByDetail = it.sourceIdsByDetail.mapValues { (_, ids) -> ids.toList() })
                },
                workoutSources = provenance.workoutSources.toList(),
                workoutDedupeDecisions = provenance.workoutDedupeDecisions.toList(),
            )
        },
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
    ): AnalyticalV7FolderObserver? {
        if (!BuildConfig.EXPORT_ENGINE_DEBUGGABLE) return null
        return AnalyticalV7FolderObserver { operation, data, settings, files, baseline ->
            val owner = currentCoroutineContext()[Owner] ?: return@AnalyticalV7FolderObserver
            val preview = owner.preview ?: return@AnalyticalV7FolderObserver
            if (owner.operation != operation || owner.data !== data || owner.captured != settings ||
                (if (settings.writeMode == WriteMode.OVERWRITE) baseline != null else baseline?.keys != preview.formats.toSet()) ||
                files.map { it.format } != preview.formats ||
                files.any { file ->
                    val base = if (file.format == ExportFormat.OBSIDIAN_BASES) "${data.date}-bases" else "${data.date}"
                    file.relativePath != "health/$base.${file.format.fileExtension}" ||
                        file.byteCount !in 1..preview.maximumOutputBytes || file.previewOmittedByteCount != 0
                } ||
                files.sumOf { it.byteCount } > MAXIMUM_FOLDER_TOTAL_BYTES ||
                !owner.claimed.compareAndSet(false, true)
            ) return@AnalyticalV7FolderObserver
            val comparison = try {
                val configuration = Json.encodeToString(ExportSettings.serializer(), checkNotNull(owner.saved)).encodeToByteArray()
                val capture = Json.encodeToString(HealthData.serializer(), data).encodeToByteArray()
                val incumbent = files.map { file ->
                    file.content.encodeToByteArray().also { require(it.size == file.byteCount) }
                }
                val destination = baseline?.mapValues { (_, content) ->
                    require(content == null || content.length <= preview.maximumOutputBytes)
                    content?.encodeToByteArray()?.also { require(it.size <= preview.maximumOutputBytes) }
                }
                val framed = preview == Preview.FOUR_FORMATS &&
                    (needsFrames(incumbent) || needsFrames(destination?.values?.filterNotNull().orEmpty()))
                val candidate = render(hostFactory, preview, configuration, capture, destination, framed)
                if (candidate.zip(incumbent).all { (rendered, expected) -> rendered.contentEquals(expected) }) {
                    Comparison.MATCH
                } else Comparison.MISMATCH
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

    private fun needsFrames(files: Collection<ByteArray>): Boolean =
        files.any { it.size > FRAME_BYTES } || files.sumOf { it.size } > COMPACT_FOLDER_TOTAL_BYTES

    private suspend fun render(
        factory: TypeScriptDailyShadowHostFactory,
        preview: Preview,
        settings: ByteArray,
        capture: ByteArray,
        destination: Map<ExportFormat, ByteArray?>?,
        framed: Boolean,
    ): List<ByteArray> =
        runInterruptible(Dispatchers.Default) {
            val captureLimit = if (preview == Preview.FOUR_FORMATS) MAXIMUM_FOLDER_CAPTURE_BYTES else MAXIMUM_INPUT_BYTES
            require(settings.size in 1..MAXIMUM_INPUT_BYTES && capture.size in 1..captureLimit)
            require(destination == null || destination.values.sumOf { it?.size ?: 0 } <= MAXIMUM_FOLDER_TOTAL_BYTES)
            val encoder = Base64.getEncoder()
            val host = factory.create()
            var completed = false
            try {
                val transport = NativeTypeScriptDailyShadowPlanner.Transport(host)
                val configure = if (framed) "acceptV7FramedFolderSettings" else "acceptV7BodyPreviewSettings"
                check(transport.call(configure, chunk = encoder.encodeToString(settings)) === JsonNull)
                destination?.let { baseline ->
                    for (format in preview.formats) {
                        val prior = baseline.getValue(format)
                        if (framed) sendBaseline(transport, format, prior, encoder)
                        else check(transport.call("acceptV7FolderBaseline",
                            "format" to JsonPrimitive(format.previewKey()),
                            "present" to JsonPrimitive(prior != null),
                            chunk = prior?.let(encoder::encodeToString).orEmpty()) === JsonNull)
                    }
                }
                val operation = if (destination == null) preview.operation else "renderV7FolderDestinationPreview"
                val output = transport.call(operation, chunk = encoder.encodeToString(capture))
                val bytes = if (preview == Preview.FOUR_FORMATS) {
                    val files = output as? JsonObject
                    val keys = preview.formats.map { it.previewKey() }
                    check(files != null && files.keys == keys.toSet())
                    if (framed) readFiles(transport, files, keys)
                    else keys.map { decodeFile(files.getValue(it), FRAME_BYTES) }
                } else listOf(decodeFile(output, preview.maximumOutputBytes))
                check(bytes.sumOf { it.size } <= MAXIMUM_FOLDER_TOTAL_BYTES)
                check(transport.call("disposeSession") === JsonNull)
                completed = true
                bytes
            } finally {
                if (!completed) try { host.cancel() } catch (_: Exception) { /* Retain the comparison failure. */ }
                try { host.close() } catch (_: Exception) { /* The host owns terminal teardown. */ }
            }
        }

    private fun sendBaseline(
        transport: NativeTypeScriptDailyShadowPlanner.Transport,
        format: ExportFormat,
        bytes: ByteArray?,
        encoder: Base64.Encoder,
    ) {
        val size = bytes?.size ?: 0
        var offset = 0
        do {
            val end = minOf(size, offset + FRAME_BYTES)
            val chunk = bytes?.let { encoder.encodeToString(it.copyOfRange(offset, end)) }.orEmpty()
            check(transport.call("acceptV7FolderBaselinePart",
                "format" to JsonPrimitive(format.previewKey()),
                "offset" to JsonPrimitive(offset),
                "present" to JsonPrimitive(bytes != null),
                "last" to JsonPrimitive(end == size),
                chunk = chunk) === JsonNull)
            offset = end
        } while (offset < size)
    }

    private fun readFiles(
        transport: NativeTypeScriptDailyShadowPlanner.Transport,
        sizes: JsonObject,
        formats: List<String>,
    ): List<ByteArray> {
        val counts = formats.map { format ->
            val field = sizes.getValue(format) as? JsonPrimitive
            val value = field?.content?.toIntOrNull()
            check(field != null && !field.isString && value != null &&
                value in 1..MAXIMUM_FOLDER_FILE_BYTES && field.content == value.toString())
            value
        }
        check(counts.sum() <= MAXIMUM_FOLDER_TOTAL_BYTES)
        return formats.zip(counts).map { (format, count) ->
            val bytes = ByteArray(count)
            var offset = 0
            while (offset < count) {
                val length = minOf(FRAME_BYTES, count - offset)
                val chunk = decodeFile(transport.call("readV7FolderFile",
                    "format" to JsonPrimitive(format), "offset" to JsonPrimitive(offset)), length)
                check(chunk.size == length)
                chunk.copyInto(bytes, offset)
                offset += length
            }
            bytes
        }
    }

    private fun decodeFile(output: JsonElement, maximumBytes: Int): ByteArray {
        val encoded = output as? JsonPrimitive
        check(encoded != null && encoded.isString && encoded.content.length <= (maximumBytes + 2) / 3 * 4)
        val bytes = Base64.getDecoder().decode(encoded.content)
        check(bytes.size in 1..maximumBytes && Base64.getEncoder().encodeToString(bytes) == encoded.content)
        return bytes
    }

    fun hostFactory(context: Context): TypeScriptDailyShadowHostFactory = TypeScriptDailyShadowHostFactory {
        val host = HealthMdDailyShadowHost.forV7BodyPreviewComparison(context)
        object : TypeScriptDailyShadowHostClient {
            override fun execute(controlJSON: String, chunkBase64: String): String = host.execute(controlJSON, chunkBase64)
            override fun cancel() = host.cancel()
            override fun close() = host.close()
        }
    }

    fun productionObserver(context: Context): AnalyticalV7FolderObserver? = observer(hostFactory(context))
}
