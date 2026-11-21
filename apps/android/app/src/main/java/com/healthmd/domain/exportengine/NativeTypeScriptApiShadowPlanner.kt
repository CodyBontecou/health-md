package com.healthmd.domain.exportengine

import com.healthmd.data.export.APIExportEnvelopeBuilder
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.rawexport.ExportMode
import com.healthmd.core.CoreMetricRegistrySnapshot
import com.healthmd.domain.model.ExportDetailSelection
import com.healthmd.domain.model.HEALTHMD_CORE_REGISTRY_SHA256
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.render.HealthMdRenderInputAdapter
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import com.healthmd.typescripthost.DailyShadowResponseValidator
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.serialization.json.*

private typealias Descriptor = NativeTypeScriptDailyShadowPlanner.Companion.Descriptor

/** Only observed failure-only inputs; mixed-day admission retains its separate reason guard. */
internal fun admitsTypeScriptApiFailureOnly(request: FrozenAPIExportRequest, failure: FailedDateDetail): Boolean =
    when (failure.reason) {
        ExportFailureReason.NO_HEALTH_DATA -> failure.errorDetails?.all { it.code in 0x20..0x7e } != false
        ExportFailureReason.ACCESS_DENIED -> failure.errorDetails == null
        ExportFailureReason.DEVICE_LOCKED -> failure.errorDetails == null && request.mode == ExportEngineMode.shadow &&
            request.maxDaysPerBatch == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS &&
            request.maxEncodedBytes == FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES
        else -> false
    }

/** Closed two-success source profile; common capture/profile authority is checked by each caller. */
internal fun admitsTypeScriptApiTwoSuccessfulDays(request: FrozenAPIExportRequest): Boolean =
    request.mode == ExportEngineMode.shadow && request.suppliedPin == null && request.calendarTimeZone == "UTC" &&
        request.requestedDates.size == 2 && request.records.size == 2 && request.failedDateDetails.isEmpty() &&
        request.records.map { it.date } == request.requestedDates &&
        request.requestedDates.last() == request.requestedDates.first().plusDays(1)

/**
 * Captured default API policy: two positive steps days surrounding one empty UTC day.
 * The caller still verifies profile/capture authority before using this predicate.
 */
internal fun admitsTypeScriptApiThreeDayInteriorFailure(request: FrozenAPIExportRequest): Boolean {
    val dates = request.requestedDates
    if (request.mode != ExportEngineMode.shadow || request.suppliedPin != null ||
        request.calendarTimeZone != "UTC" || dates.size != 3 ||
        dates.zipWithNext().any { (left, right) -> right.toEpochDay() - left.toEpochDay() != 1L } ||
        request.records.map { it.date } != listOf(dates.first(), dates.last()) ||
        request.failedDateDetails != listOf(FailedDateDetail(dates[1], ExportFailureReason.NO_HEALTH_DATA)) ||
        request.maxDaysPerBatch != FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS ||
        request.maxEncodedBytes != FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES) return false
    return admitsTypeScriptDefaultStepsApiInputs(request)
}

/** Scheduled comparison remains closed over the original eight-day split. */
internal fun admitsTypeScriptApiEightDayDefaultSplit(request: FrozenAPIExportRequest): Boolean =
    request.requestedDates.size == 8 && admitsTypeScriptApiContiguousSuccessfulDays(request)

/** Candidate input shape. The foreground owner still checks original date and capture authority. */
internal fun admitsTypeScriptApiContiguousSuccessfulDays(request: FrozenAPIExportRequest): Boolean {
    val dates = request.requestedDates
    if (request.mode != ExportEngineMode.shadow || request.suppliedPin != null || request.calendarTimeZone != "UTC" ||
        !request.settings.executionSleepCaptureAuthorityIsFrozen || dates.size !in 3..8 ||
        dates.zipWithNext().any { (left, right) -> right.toEpochDay() - left.toEpochDay() != 1L } ||
        request.records.map { it.date } != dates || request.failedDateDetails.isNotEmpty() ||
        request.maxDaysPerBatch != FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_DAYS ||
        request.maxEncodedBytes != FrozenAPIExportRequest.DEFAULT_MAX_API_BATCH_BYTES) return false
    return admitsTypeScriptDefaultStepsApiInputs(request)
}

private fun admitsTypeScriptDefaultStepsApiInputs(request: FrozenAPIExportRequest): Boolean {
    val settings = request.settings
    if (settings.executionEngineAuthorityIsFrozen || settings.executionProviderCaptureAuthority != null ||
        settings.executionProviderCaptureAuthorityIsFrozen || settings.exportMode != ExportMode.COMPATIBILITY ||
        settings.exportTarget != ExportTarget.API_ENDPOINT || !settings.includeMetadata || !settings.groupByCategory ||
        settings.includeGranularData || settings.exportDetailSelection() != ExportDetailSelection() ||
        settings.formatCustomization.forFrozenApiV4() != FormatCustomization() ||
        settings.metricSelection != MetricSelectionState() ||
        settings.dataTypes != DataTypeSelection().deselectAll().copy(activity = true) ||
        settings.selectedExportFormats != setOf(ExportFormat.MARKDOWN)) return false
    return request.records.all { record ->
        val steps = record.activity.steps
        steps != null && steps > 0 && record == HealthData(record.date, activity = ActivityData(steps = steps))
    }
}

/** Two observed historical Berlin sleep record policies, under the incumbent's shadow authority. */
internal fun usesTypeScriptBerlinApiSleepProjection(request: FrozenAPIExportRequest): Boolean {
    if (request.mode != ExportEngineMode.shadow || request.calendarTimeZone != "Europe/Berlin" ||
        request.settings.includeGranularData || request.requestedDates.size != 1 ||
        request.failedDateDetails.isNotEmpty()) return false
    val record = request.records.singleOrNull() ?: return false
    if (record.date != request.requestedDates.single() ||
        record.sleep.sessions.isEmpty() || record.sleep.stages.isEmpty()) return false
    return when (request.settings.exportDetailSelection()) {
        ExportDetailSelection(),
        ExportDetailSelection(sleepSessions = true, sleepStages = true, sleepSessionList = true) -> true
        else -> false
    }
}

/** Explicit destination-neutral API candidate; never sends requests or changes an engine pin. */
class NativeTypeScriptApiShadowPlanner(
    private val registryProvider: TypeScriptApiShadowRegistryProvider,
    private val hostFactory: TypeScriptDailyShadowHostFactory,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default,
) : APITypeScriptCandidatePlanner {
    private enum class Outcome {
        SUCCESSFUL_DAY, FAILURE_ONLY_DAY, MIXED_ADJACENT_DAYS, TWO_SUCCESSFUL_ADJACENT_DAYS,
        THREE_DAY_INTERIOR_FAILURE, CONTIGUOUS_SUCCESSFUL_DAYS,
    }
    override suspend fun plan(request: FrozenAPIExportRequest): ExportArtifactPlan =
        runInterruptible(dispatcher) {
            val outcome = admit(request)
            var client: TypeScriptDailyShadowHostClient? = null
            var completed = false
            try {
                val registry = registryProvider.snapshot(request)
                authority(registry)
                val zone = request.calendarTimeZone
                val customization = request.settings.formatCustomization.forFrozenApiV4()
                val configuration = HealthMdSemanticInputAdapter.sessionConfiguration(
                    sessionId = request.ids.sessionId,
                    profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                    selection = request.settings.metricSelection, registry = registry,
                    calendarTimeZone = zone, retainPlatformExtensions = false, captureContext = request.captureContext,
                )
                val batches = HealthMdSemanticInputAdapter.boundedBatches(
                    sessionId = request.ids.sessionId,
                    profile = HealthMdSemanticInputAdapter.Profile.FROZEN_V4,
                    healthData = request.records, registry = registry,
                    converter = customization.unitConverter, calendarTimeZone = zone,
                    timeFormat = customization.timeFormat,
                    includeLegacyAndroidAliases = customization.includeLegacyAndroidAliases,
                    includeAndroidNativeFields = customization.includeAndroidNativeFields,
                    captureContext = request.captureContext,
                ).map { it.bytes }
                client = hostFactory.create()
                val transport = NativeTypeScriptDailyShadowPlanner.Transport(client)
                val opened = transport.call("open", "operation" to JsonPrimitive("android_frozen_v4_api_v1_shadow")).obj("interfaceVersion")
                exactNumber(opened.getValue("interfaceVersion"), 1)
                transport.upload("semantic_configuration", 0, configuration).mustBeNull()
                var lastDescriptor: Descriptor? = null
                batches.forEachIndexed { index, bytes ->
                    val progress = transport.upload("semantic_batch", index, bytes).obj("state", "nextBatchIndex", "result")
                    if (progress.text("state") != if (index == batches.lastIndex) "completed" else "processing") invalid()
                    exactNumber(progress.getValue("nextBatchIndex"), index + 1)
                    lastDescriptor = descriptor(progress.getValue("result"), SEMANTIC_BYTES)
                }
                val semanticDescriptor = descriptor(transport.call("semanticDescriptor"), SEMANTIC_BYTES)
                if (lastDescriptor == null || lastDescriptor != semanticDescriptor) invalid()
                val semantic = transport.read(semanticDescriptor)
                val semanticText = strictText(semantic)
                try { DailyShadowResponseValidator.validateJson(semanticText, SEMANTIC_BYTES) }
                catch (_: DailyShadowResponseValidator.Failure) { invalid() }
                val semanticRoot = Json.parseToJsonElement(semanticText) as? JsonObject ?: invalid()
                if (semanticRoot.text("schema") != "healthmd.semantic_result" || semanticRoot.text("state") != "completed" ||
                    semanticRoot.text("profile") != request.profile.name || semanticRoot.text("session_id") != request.ids.sessionId ||
                    semanticRoot.text("registry_sha256") != registry.registrySha256) invalid()
                exactNumber(semanticRoot.getValue("core_api_version"), 3)
                exactNumber(semanticRoot.getValue("canonical_model_version"), 1)
                exactNumber(semanticRoot.getValue("semantic_input_version"), 1)
                exactNumber(semanticRoot.getValue("profile_revision"), 1)
                exactNumber(semanticRoot.getValue("next_batch_index"), batches.size)
                val days = semanticRoot["days"] as? JsonArray ?: invalid()
                if (outcome == Outcome.TWO_SUCCESSFUL_ADJACENT_DAYS || outcome == Outcome.THREE_DAY_INTERIOR_FAILURE ||
                    outcome == Outcome.CONTIGUOUS_SUCCESSFUL_DAYS) {
                    if (days.map { (it as? JsonObject)?.text("owner_date") } != request.records.map { it.date.toString() }) invalid()
                } else if (outcome != Outcome.FAILURE_ONLY_DAY) {
                    if (days.size != 1 || (days.single() as? JsonObject)?.text("owner_date") != request.records.single().date.toString()) invalid()
                } else {
                    if (batches.size != 1 || days.isNotEmpty()) invalid()
                    exactNumber(semanticRoot["records_accepted"] ?: invalid(), 0)
                    exactNumber(semanticRoot["records_filtered"] ?: invalid(), 0)
                    for (key in listOf("rollups", "retained_extensions")) {
                        if ((semanticRoot[key] as? JsonArray)?.isEmpty() != true) invalid()
                    }
                }
                if (outcome == Outcome.CONTIGUOUS_SUCCESSFUL_DAYS) {
                    val successfulDays = request.records.size
                    if (batches.size != successfulDays) invalid()
                    exactNumber(semanticRoot["records_accepted"] ?: invalid(), successfulDays)
                    exactNumber(semanticRoot["records_filtered"] ?: invalid(), 0)
                    if ((semanticRoot["rollups"] as? JsonArray)?.isEmpty() != true ||
                        (semanticRoot["retained_extensions"] as? JsonArray)?.isEmpty() != true) invalid()
                }
                // The handoff is this session's own verified TS result, never an external fixture/result.
                authority(registry)
                val render = renderInput(request, registry, zone, semantic, outcome)
                transport.upload("render_configuration", 0, render.configuration).mustBeNull()
                render.batches.forEachIndexed { index, bytes ->
                    val accepted = transport.upload("render_batch", index, bytes).obj("nextBatchIndex", "finalBatchAccepted")
                    exactNumber(accepted.getValue("nextBatchIndex"), index + 1)
                    if (accepted.boolean("finalBatchAccepted") != (index == render.batches.lastIndex)) invalid()
                }
                val header = transport.call("finishPlan").metadata(2048,"schema", "artifactPlanVersion", "requestId", "sessionId", "profile", "artifactCount", "totalByteCountDecimal")
                if (header.text("schema") != ExportArtifactPlan.SCHEMA || header.text("requestId") != request.ids.requestId ||
                    header.text("sessionId") != request.ids.sessionId || header.text("profile") != request.profile.name) invalidPlan()
                exactNumber(header.getValue("artifactPlanVersion"), 1)
                val firstApiIndex = when (outcome) {
                    Outcome.FAILURE_ONLY_DAY -> 0
                    Outcome.CONTIGUOUS_SUCCESSFUL_DAYS -> request.records.size
                    Outcome.TWO_SUCCESSFUL_ADJACENT_DAYS, Outcome.THREE_DAY_INTERIOR_FAILURE -> 2
                    else -> 1
                }
                val artifactCountValue = header.getValue("artifactCount")
                val artifactCount = if (outcome == Outcome.MIXED_ADJACENT_DAYS || outcome == Outcome.TWO_SUCCESSFUL_ADJACENT_DAYS) {
                    val count = (artifactCountValue as? JsonPrimitive)?.takeUnless { it.isString }?.content ?: invalid()
                    if (count != (firstApiIndex + 1).toString() && count != (firstApiIndex + 2).toString()) invalid()
                    // Either limiting control necessarily separates these two outcomes.
                    if ((request.maxDaysPerBatch == 1 || request.maxEncodedBytes == 1uL) && count != (firstApiIndex + 2).toString()) invalid()
                    count.toInt()
                } else {
                    val apiBatches = if (outcome == Outcome.CONTIGUOUS_SUCCESSFUL_DAYS &&
                        firstApiIndex > request.maxDaysPerBatch) 2 else 1
                    val count = firstApiIndex + apiBatches
                    exactNumber(artifactCountValue, count)
                    count
                }
                val total = decimal(header.text("totalByteCountDecimal"), TOTAL_ARTIFACT_BYTES)
                val items = (0 until artifactCount).map { index ->
                    val metadata = transport.call("artifactDescriptor", "index" to JsonPrimitive(index)).metadata(9216,
                        "artifactId", "relativePath", "mediaType", "writeMode", "byteCountDecimal", "sha256",
                    )
                    val isApi = index >= firstApiIndex
                    val path = if (isApi) apiArtifactPath(request.ids.requestId, index - firstApiIndex) else "health/${request.records[index].date}.json"
                    val mode = if (isApi) ExportArtifactWriteMode.api_post else ExportArtifactWriteMode.overwrite
                    if (metadata.text("relativePath") != path || metadata.text("mediaType") != "application/json" || metadata.text("writeMode") != mode.name) invalidPlan()
                    val maximum = if (isApi) TOTAL_ARTIFACT_BYTES else ARTIFACT_BYTES
                    val descriptor = Descriptor(decimal(metadata.text("byteCountDecimal"), maximum), digest(metadata.text("sha256")))
                    val content = transport.read(descriptor, index)
                    strictText(content)
                    ExportArtifactPlanItem(
                        artifactId = metadata.text("artifactId"), relativePath = path, mediaType = "application/json",
                        writeMode = mode, content = content, byteCount = descriptor.count.toULong(), sha256 = descriptor.sha256,
                    )
                }
                val fullPlan = ExportArtifactPlan(
                    schema = ExportArtifactPlan.SCHEMA, artifactPlanVersion = 1u,
                    requestId = request.ids.requestId, sessionId = request.ids.sessionId,
                    profile = request.profile, items = items, totalByteCount = total.toULong(),
                )
                val plan = fullPlan.copy(items = fullPlan.items.drop(firstApiIndex))
                transport.call("disposeSession").mustBeNull()
                completed = true
                plan
            } catch (error: Exception) {
                preserveInterruption(error)
                when (error) {
                    is TypeScriptDailyShadowException -> throw error
                    is ExportArtifactPlanValidationException -> invalidPlan()
                    else -> failure(TypeScriptDailyShadowFailureReason.HOST_UNAVAILABLE)
                }
            } finally {
                val owned = client
                if (owned != null) {
                    if (!completed) try { owned.cancel() } catch (_: Exception) { /* fixed failure retained */ }
                    try { owned.close() } catch (_: Exception) { /* no payload or provider diagnostics */ }
                }
            }
        }

    private fun renderInput(request: FrozenAPIExportRequest, registry: CoreMetricRegistrySnapshot, zone: String, semantic: ByteArray, outcome: Outcome): HealthMdRenderInputAdapter.EncodedInput {
        val customization = request.settings.formatCustomization.forFrozenApiV4()
        return HealthMdRenderInputAdapter.encode(
            semanticResult = semantic, registry = registry, calendarTimeZone = zone,
            options = HealthMdRenderInputAdapter.Options(
                requestId = request.ids.requestId, formats = listOf("json"), renderProfileRevision = 2u,
                unitSystem = if (customization.unitPreference == UnitPreference.METRIC) "metric" else "imperial",
                includeMetadata = request.settings.includeMetadata, groupByCategory = request.settings.groupByCategory,
                includePlatformExtensions = false, includeGranularData = false, detail = request.settings.exportDetailSelection(),
                rawCaptureStatus = "not_requested", writeMode = "overwrite",
                api = HealthMdRenderInputAdapter.ApiOptions(
                    envelopeVersion = request.envelopeVersion, exportedAt = request.exportedAt.toString(), source = "android",
                    dateRangeStart = request.dateRangeStart.toString(), dateRangeEnd = request.dateRangeEnd.toString(),
                    failedDateDetails = request.failedDateDetails.map { failure ->
                        HealthMdRenderInputAdapter.ApiFailureOptions(
                            ownerDate = failure.date.toString(),
                            timestamp = APIExportEnvelopeBuilder.failureTimestamp(failure.date, request.calendarTimeZone),
                            reason = APIExportEnvelopeBuilder.failureReasonWireValue(failure.reason), errorDetails = failure.errorDetails,
                        )
                    },
                    maxDaysPerBatch = request.maxDaysPerBatch, maxEncodedBytes = request.maxEncodedBytes,
                ),
                nativeApiUnits = outcome != Outcome.FAILURE_ONLY_DAY,
                nativeApiTimestamps = usesTypeScriptBerlinApiSleepProjection(request),
            ),
            presentationByOwnerDate = request.records.associateBy { it.date.toString() },
            presentationCustomization = customization, captureContext = request.captureContext,
        )
    }

    companion object {
        private const val SEMANTIC_BYTES = 33554432
        private const val ARTIFACT_BYTES = 8388608
        private const val TOTAL_ARTIFACT_BYTES = 33554432
        // runInterruptible must see the interruption even when a native wrapper converted it
        // to its fixed HostException while retaining the worker thread's interrupted flag.
        private fun preserveInterruption(error: Exception) {
            if (error is CancellationException || error is InterruptedException) throw error
            if (Thread.currentThread().isInterrupted) throw InterruptedException("shadow operation interrupted")
        }
        private fun failure(reason: TypeScriptDailyShadowFailureReason): Nothing = throw TypeScriptDailyShadowException(reason)
        private fun invalid(): Nothing = failure(TypeScriptDailyShadowFailureReason.INVALID_RESPONSE)
        private fun invalidPlan(): Nothing = failure(TypeScriptDailyShadowFailureReason.INVALID_PLAN)
        private fun admit(request: FrozenAPIExportRequest): Outcome {
            val context = request.captureContext
            if (request.profile != AndroidExportProfile.android_frozen_v4 || request.suppliedPin != null || context == null ||
                context.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS || context.exportProfileID != request.profile.publicProfileId ||
                context.zoneId.id != request.calendarTimeZone || request.envelopeVersion != 1) failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            if (usesTypeScriptBerlinApiSleepProjection(request)) return Outcome.SUCCESSFUL_DAY
            if (request.settings.includeGranularData || request.settings.exportDetailSelection() != ExportDetailSelection()) {
                failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            }
            if (request.requestedDates.size == 1 && request.records.size == 1 && request.failedDateDetails.isEmpty() &&
                request.records.single().date == request.requestedDates.single()) return Outcome.SUCCESSFUL_DAY
            if (admitsTypeScriptApiTwoSuccessfulDays(request)) return Outcome.TWO_SUCCESSFUL_ADJACENT_DAYS
            if (admitsTypeScriptApiThreeDayInteriorFailure(request)) return Outcome.THREE_DAY_INTERIOR_FAILURE
            if (admitsTypeScriptApiContiguousSuccessfulDays(request)) return Outcome.CONTIGUOUS_SUCCESSFUL_DAYS
            val failedDay = request.failedDateDetails.singleOrNull()
            if (request.requestedDates.size == 1 && request.records.isEmpty() && failedDay != null && request.calendarTimeZone == "UTC" &&
                failedDay.date == request.requestedDates.single() &&
                admitsTypeScriptApiFailureOnly(request, failedDay)) return Outcome.FAILURE_ONLY_DAY
            if (request.mode == ExportEngineMode.shadow && request.requestedDates.size == 2 && request.records.size == 1 && failedDay != null &&
                request.calendarTimeZone == "UTC" && request.records.single().date == request.requestedDates.first() &&
                failedDay.date == request.requestedDates.last() && failedDay.date == request.records.single().date.plusDays(1) &&
                failedDay.reason == ExportFailureReason.NO_HEALTH_DATA &&
                failedDay.errorDetails?.all { it.code in 0x20..0x7e } != false) return Outcome.MIXED_ADJACENT_DAYS
            failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
        }
        private fun authority(registry: CoreMetricRegistrySnapshot) {
            if (registry.profileId != "android_frozen_v4" || registry.publicProfileId != "android-frozen-v4" ||
                registry.publicSchema != ExportEnginePin.PUBLIC_SCHEMA || registry.publicSchemaVersion != 4u ||
                registry.profileRevision != 1u || registry.registryVersion != 1u || registry.registrySha256 != HEALTHMD_CORE_REGISTRY_SHA256) {
                failure(TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED)
            }
        }
        private fun JsonElement.obj(vararg keys: String): JsonObject {
            val value = this as? JsonObject ?: invalid()
            if (value.keys != keys.toSet()) invalid()
            return value
        }
        private fun JsonElement.metadata(maximum: Int, vararg keys: String): JsonObject {
            val value = obj(*keys)
            if (strictBytes(value.toString()).size > maximum) invalid()
            return value
        }
        private fun JsonElement.mustBeNull() { if (this !== JsonNull) invalid() }
        private fun JsonObject.text(key: String): String {
            val value = get(key) as? JsonPrimitive ?: invalid()
            if (!value.isString) invalid()
            return value.content
        }
        private fun JsonObject.boolean(key: String): Boolean {
            val value = get(key) as? JsonPrimitive ?: invalid()
            if (value.isString) invalid()
            return value.booleanOrNull ?: invalid()
        }
        private fun exactNumber(value: JsonElement, expected: Int) {
            if (value !is JsonPrimitive || value.isString || value.content != expected.toString()) invalid()
        }
        private fun decimal(value: String, maximum: Int): Int {
            if (!Regex("0|[1-9][0-9]{0,19}").matches(value)) invalid()
            val parsed = value.toULongOrNull() ?: invalid()
            if (parsed > maximum.toULong()) invalid()
            return parsed.toInt()
        }
        private fun digest(value: String): String { if (!Regex("[a-f0-9]{64}").matches(value)) invalid(); return value }
        private fun descriptor(value: JsonElement, maximum: Int): Descriptor {
            val objectValue = value.metadata(8192, "byteCountDecimal", "sha256")
            return Descriptor(decimal(objectValue.text("byteCountDecimal"), maximum), digest(objectValue.text("sha256")))
        }
        private fun strictBytes(value: String): ByteArray = try {
            val encoded = StandardCharsets.UTF_8.newEncoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).encode(CharBuffer.wrap(value))
            ByteArray(encoded.remaining()).also { encoded.get(it) }
        } catch (_: Exception) { invalid() }
        private fun strictText(bytes: ByteArray): String = try {
            StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: Exception) { invalid() }
    }
}
