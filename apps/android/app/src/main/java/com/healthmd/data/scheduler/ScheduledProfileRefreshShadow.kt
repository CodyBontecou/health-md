package com.healthmd.data.scheduler

import android.content.Context
import android.util.Log
import androidx.work.ListenableWorker.Result
import com.healthmd.data.export.RawArtifactPreview
import com.healthmd.BuildConfig
import com.healthmd.data.scheduler.ScheduledProfileOccurrenceMath.RefreshObservation
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportTarget
import com.healthmd.rawexport.ExportMode
import com.healthmd.rawexport.RawInstant
import com.healthmd.rawexport.RawJson
import com.healthmd.rawexport.RawProviderTypeDefinition
import com.healthmd.rawexport.RawRangeBehavior
import com.healthmd.rawexport.RawSnapshotRequest
import com.healthmd.rawexport.RawSnapshotManifest
import com.healthmd.rawexport.RawSnapshotScope
import com.healthmd.rawexport.RawSnapshotStatus
import com.healthmd.rawexport.RawTypeReport
import com.healthmd.testing.TestMode
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.time.Instant
import java.time.LocalDate
import java.util.Base64
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal data class RawAccountingRecord(val wire: String, val endpoint: String?, val medicalCandidate: String?)

/** Synthetic-only comparison. The scheduler never awaits or consumes the result. */
internal object ScheduledProfileRefreshShadow {
    private enum class Phase(val label: String) {
        NEXT("refresh-next"), DUE("refresh-due"), OCCURRENCE("scheduled-due"), CADENCE("scheduled-cadence"),
        RESIDUAL("scheduled-residual"), RESIDUAL_GROUPS("scheduled-residual-groups"),
        RETRY_CHECKPOINT("scheduled-retry-checkpoint"), REFRESH_SETTLEMENT("scheduled-refresh-settlement"),
        RETRY_DISPOSITION("scheduled-retry-disposition"), RAW_RANGES("scheduled-raw-ranges"),
        RAW_PROVIDER_AGGREGATE("raw-provider-aggregate"), RAW_RANGE_AGGREGATE("raw-range-aggregate"),
        RAW_PROVIDER_SELECTION("raw-provider-selection"), RAW_PREVIEW("raw-preview-summary"),
        RAW_PREVIEW_BYTES("raw-preview-bytes"), RAW_MANIFEST_STATUS("raw-manifest-status"),
        RAW_REPORT_NORMALIZATION("raw-report-normalization"), RAW_PROVIDER_TERMINATION("raw-provider-termination"),
        RAW_RANGE_ADMISSION("raw-range-admission"), RAW_MANIFEST_ACCOUNTING("raw-manifest-accounting");

        val comparing = AtomicBoolean()
    }

    private val scope by lazy { CoroutineScope(Dispatchers.IO) }

    val isEnabled: Boolean
        get() = BuildConfig.COMPOSER_DRAFT_SHADOW && TestMode.isActive

    fun observe(context: Context, entry: ScheduledProfileEntry, nowMillis: Long, observed: RefreshObservation) {
        val phase = when (observed) {
            is RefreshObservation.Next -> Phase.NEXT
            is RefreshObservation.Due -> Phase.DUE
        }
        if (!entry.isEnabled || !entry.todayRefreshEnabled) return
        submit(context, phase) {
            val projection = ScheduledProfileOccurrenceMath.refreshComparison(entry, nowMillis, observed) ?: return@submit null
            val input = JSONArray(listOf(nowMillis, entry.hour * 60 + entry.minute, entry.todayRefreshMinutes,
                entry.isEnabled, entry.todayRefreshEnabled, JSONObject.NULL, entry.lastRefreshSuccessEpochMillis ?: JSONObject.NULL))
            val request = JSONArray().put("refresh-occurrence").put(input)
                .put(JSONArray(projection.todaySlots)).put(projection.tomorrowPreferred)
            val expected = JSONArray().put(projection.next ?: JSONObject.NULL).put(projection.due ?: JSONObject.NULL)
            request to expected
        }
    }

    fun observeOccurrence(
        context: Context,
        entry: ScheduledProfileEntry,
        nowMillis: Long,
        observed: ScheduledProfileEntry.DueOccurrence?,
    ) {
        submit(context, Phase.OCCURRENCE) {
            if (entry.pendingExports.size > 32 || entry.pendingExports.any {
                it.id.length > 128 || it.ownerEpochDays.size > 31
            }) return@submit null
            val projection = ScheduledProfileOccurrenceMath.dueComparison(entry, nowMillis)
            val boundary = projection.boundary?.let { (millis, day) -> JSONArray().put(millis).put(day) }
            val pending = JSONArray()
            entry.pendingExports.forEach { group ->
                pending.put(JSONArray().put(group.id).put(group.fireAtMillis)
                    .put(JSONArray(group.ownerEpochDays)).put(group.refreshSlotMillis ?: JSONObject.NULL))
            }
            val request = JSONArray().put("android-scheduled-due").put(entry.isEnabled)
                .put(projection.today).put(entry.lookbackDays).put(boundary ?: JSONObject.NULL)
                .put(entry.lastSuccessEpochMillis ?: JSONObject.NULL).put(projection.refresh ?: JSONObject.NULL).put(pending)
            val expected = observed?.let { due ->
                val index = due.pendingExport?.let { entry.pendingExports.indexOf(it).takeIf { index -> index >= 0 } }
                if (due.pendingExport != null && index == null) return@submit null
                JSONArray().put(due.fireAtMillis).put(JSONArray(due.exportDates.map { it.toEpochDay() }))
                    .put(index ?: JSONObject.NULL).put(due.refreshSlotMillis ?: JSONObject.NULL)
            } ?: JSONObject.NULL
            request to expected
        }
    }

    fun observeCadence(context: Context, entry: ScheduledProfileEntry, nowMillis: Long, next: Instant?) {
        submit(context, Phase.CADENCE) {
            val projection = ScheduledProfileOccurrenceMath.cadenceComparison(entry, nowMillis)
            val candidates = JSONArray()
            projection.candidates.forEach { candidate ->
                candidates.put(candidate?.let { (day, millis) -> JSONArray().put(day).put(millis) } ?: JSONObject.NULL)
            }
            val request = JSONArray().put("android-scheduled-cadence").put(nowMillis)
                .put(projection.today).put(entry.anchorEpochDay).put(entry.cadenceUnit.name.lowercase(Locale.ROOT))
                .put(entry.cadenceValue).put(entry.weekdayIso).put(candidates)
            val expected = JSONArray().put(projection.latest ?: JSONObject.NULL).put(next?.toEpochMilli() ?: JSONObject.NULL)
            request to expected
        }
    }

    fun observeResidual(
        context: Context,
        attempted: List<LocalDate>,
        target: ExportTarget,
        mode: ExportMode,
        result: ExportResult,
        remaining: Set<LocalDate>,
    ) {
        submit(context, Phase.RESIDUAL) {
            val dateLists = listOf(
                attempted, result.remainingDates, result.retryOperationIds.keys,
                result.retryFolderOperationIds.keys, result.retryDriveOperationIds.keys,
                result.freshCaptureRetryDates, result.failedDateDetails.map { it.date },
            )
            if (dateLists.any { it.size > 64 }) return@submit null
            val request = JSONArray().put("android-scheduled-residual")
                .put(mode == ExportMode.RAW_SNAPSHOT).put(target == ExportTarget.API_ENDPOINT)
                .put(result.successCount).put(result.totalCount)
            dateLists.forEach { dates -> request.put(JSONArray(dates.map(LocalDate::toEpochDay))) }
            request to JSONArray(remaining.map(LocalDate::toEpochDay))
        }
    }

    fun observeResidualGroups(
        context: Context,
        remaining: Set<LocalDate>,
        refreshDate: LocalDate?,
        result: ExportResult,
        fallbackOperationId: String?,
        replacements: List<ScheduledProfilePendingExport>,
    ) {
        submit(context, Phase.RESIDUAL_GROUPS) {
            val retryMaps = listOf(result.retryOperationIds, result.retryFolderOperationIds, result.retryDriveOperationIds)
            if (remaining.size > 64 || result.freshCaptureRetryDates.size > 64 || retryMaps.any { it.size > 64 }) {
                return@submit null
            }
            // Operation identity stays local. Only frame-local equality labels cross the host boundary.
            val labels = mutableMapOf<String, Int>()
            val request = JSONArray().put("android-scheduled-residual-groups")
                .put(result.exportMode == ExportMode.RAW_SNAPSHOT)
                .put(refreshDate?.toEpochDay() ?: JSONObject.NULL)
                .put(JSONArray(remaining.map(LocalDate::toEpochDay)))
                .put(JSONArray(result.freshCaptureRetryDates.map(LocalDate::toEpochDay)))
            retryMaps.forEach { retryMap ->
                request.put(JSONArray().also { entries ->
                    retryMap.forEach { (date, operationId) ->
                        entries.put(JSONArray().put(date.toEpochDay()).put(labels.getOrPut(operationId) { labels.size }))
                    }
                })
            }
            request.put(fallbackOperationId?.let { labels.getOrPut(it) { labels.size } } ?: JSONObject.NULL)
            val expected = JSONArray()
            replacements.forEach { replacement ->
                val label = replacement.durableOperationId?.let(labels::getValue)
                expected.put(JSONArray().put(label ?: JSONObject.NULL).put(JSONArray(replacement.ownerEpochDays))
                    .put(replacement.refreshSlotMillis != null))
            }
            request to expected
        }
    }

    fun observeRetryCheckpoint(
        context: Context,
        before: ScheduledProfileEntry,
        fireAtMillis: Long?,
        attemptedId: String?,
        replacements: List<ScheduledProfilePendingExport>,
        after: ScheduledProfileEntry,
    ) {
        submit(context, Phase.RETRY_CHECKPOINT) {
            if (before.pendingExports.size > 32 || replacements.size > 32) return@submit null
            val input = before.pendingExports + replacements
            // Sorted ranks preserve native ID order without sending any identifier to JavaScript.
            val ranks = (input.map { it.id } + listOfNotNull(attemptedId)).distinct().sorted()
                .withIndex().associate { it.value to it.index }
            fun encode(groups: List<ScheduledProfilePendingExport>): JSONArray = JSONArray().also { rows ->
                groups.forEach { group ->
                    rows.put(JSONArray().put(ranks.getValue(group.id)).put(group.fireAtMillis)
                        .put(group.ownerEpochDays.minOrNull() ?: JSONObject.NULL))
                }
            }
            val positions = after.pendingExports.map { selected -> input.indexOfFirst { it === selected } }
            check(positions.none { it < 0 })
            val request = JSONArray().put("android-scheduled-retry-checkpoint")
                .put(before.lastSuccessEpochMillis ?: JSONObject.NULL).put(fireAtMillis ?: JSONObject.NULL)
                .put(attemptedId?.let(ranks::getValue) ?: JSONObject.NULL)
                .put(encode(before.pendingExports)).put(encode(replacements))
            request to JSONArray().put(after.lastSuccessEpochMillis ?: JSONObject.NULL).put(JSONArray(positions))
        }
    }

    fun observeRefreshSettlement(
        context: Context,
        refreshSlot: Long?,
        refreshDate: LocalDate?,
        mode: ExportMode,
        result: ExportResult,
        cancelledRemaining: Set<LocalDate>?,
        settledSlot: Long?,
    ) {
        submit(context, Phase.REFRESH_SETTLEMENT) {
            val unresolved = if (cancelledRemaining == null) {
                result.failedDateDetails.any { it.date == refreshDate }
            } else {
                refreshDate in cancelledRemaining
            }
            val request = JSONArray().put("android-scheduled-refresh-settlement")
                .put(refreshSlot ?: JSONObject.NULL).put(refreshDate != null)
                .put(mode == ExportMode.RAW_SNAPSHOT).put(result.wasCancelled)
                .put(result.successCount).put(result.totalCount).put(unresolved)
            request to JSONArray().put(settledSlot ?: JSONObject.NULL)
        }
    }

    fun observeRetryDisposition(
        context: Context,
        checkpointPersisted: Boolean,
        generationMatches: Boolean,
        driveReauthorization: Boolean,
        hasCompletedDayWork: Boolean,
        mode: ExportMode,
        attemptCount: Int,
        attemptLimit: Int,
        disposition: Result,
    ) {
        submit(context, Phase.RETRY_DISPOSITION) {
            val outcome = when (disposition) {
                is Result.Success -> "success"
                is Result.Failure -> "failure"
                is Result.Retry -> "retry"
                else -> error("Unknown WorkManager disposition")
            }
            val request = JSONArray().put("android-scheduled-retry-disposition").put(checkpointPersisted)
                .put(generationMatches).put(driveReauthorization).put(hasCompletedDayWork)
                .put(mode == ExportMode.RAW_SNAPSHOT).put(attemptCount).put(attemptLimit)
            request to JSONArray().put(outcome)
        }
    }

    fun observeRawRanges(
        context: Context,
        ownerDates: List<LocalDate>,
        ranges: List<Pair<LocalDate, LocalDate>>,
        results: List<ExportResult>,
    ) {
        submit(context, Phase.RAW_RANGES) {
            if (ownerDates.size > 64) return@submit null
            val request = JSONArray().put("android-scheduled-raw-ranges")
                .put(JSONArray(ownerDates.map(LocalDate::toEpochDay)))
                .put(JSONArray(results.map { it.wasCancelled }))
            val planned = JSONArray()
            ranges.forEach { (first, last) ->
                planned.put(JSONArray().put(first.toEpochDay()).put(last.toEpochDay()))
            }
            request to JSONArray().put(planned).put(results.size)
        }
    }

    fun observeRawAggregate(
        context: Context,
        results: List<ExportResult>,
        selectedProviderCount: Int?,
        aggregate: ExportResult,
    ) {
        val phase = if (selectedProviderCount == null) Phase.RAW_RANGE_AGGREGATE else Phase.RAW_PROVIDER_AGGREGATE
        submit(context, phase) {
            if (results.size > 64 || results.sumOf { it.failedDateDetails.size.toLong() } > 128) return@submit null
            fun summarize(result: ExportResult): JSONArray {
                val failures = JSONArray()
                result.failedDateDetails.forEach { failure ->
                    failures.put(JSONArray().put(failure.date.toEpochDay()).put(failure.reason.ordinal))
                }
                return JSONArray().put(result.successCount).put(result.totalCount).put(result.artifactCount)
                    .put(result.wasCancelled).put(result.httpStatusCode ?: JSONObject.NULL).put(failures)
            }
            val inputs = JSONArray()
            results.forEach { inputs.put(summarize(it)) }
            val request = JSONArray().put("android-raw-result-aggregate")
                .put(selectedProviderCount ?: JSONObject.NULL).put(inputs)
            request to summarize(aggregate)
        }
    }

    fun observeRawProviderSelection(
        context: Context,
        requested: String,
        allConnected: String,
        connected: Set<String>,
        selected: List<String>,
    ) {
        submit(context, Phase.RAW_PROVIDER_SELECTION) {
            if (connected.size > 64) return@submit null
            val ranks = (connected + requested + allConnected).sorted().withIndex().associate { it.value to it.index }
            val request = JSONArray().put("android-raw-provider-selection").put(ranks.getValue(requested))
                .put(ranks.getValue(allConnected)).put(JSONArray(connected.map(ranks::getValue)))
            request to JSONArray(selected.map(ranks::getValue))
        }
    }

    fun observeRawPreview(
        context: Context,
        start: LocalDate,
        end: LocalDate,
        selectionRequired: Boolean,
        providerOutcomes: List<String>?,
        preview: ExportPreview,
    ) {
        submit(context, Phase.RAW_PREVIEW) {
            if (providerOutcomes != null && providerOutcomes.size > 64) return@submit null
            val request = JSONArray().put("android-raw-preview-summary").put(start.toEpochDay()).put(end.toEpochDay())
                .put(selectionRequired).put(providerOutcomes?.let(::JSONArray) ?: JSONObject.NULL)
            val day = preview.days.single()
            val expected = JSONArray().put(preview.requestedDateCount).put(preview.previewedDateCount)
                .put(day.failureReason?.name ?: JSONObject.NULL).put(JSONArray(day.issues.map { it.kind.name }))
                .put(day.files.size).put(JSONArray().put(day.requestedDates.size)
                    .put(day.requestedDates.firstOrNull()?.toEpochDay() ?: JSONObject.NULL)
                    .put(day.requestedDates.lastOrNull()?.toEpochDay() ?: JSONObject.NULL))
            request to expected
        }
    }

    internal fun observeRawPreviewBytes(
        context: Context,
        byteCount: Long,
        maximumBytes: Int,
        headBytes: Int,
        tailBytes: Int,
        head: ByteArray,
        tail: ByteArray?,
        preview: RawArtifactPreview,
    ) {
        submit(context, Phase.RAW_PREVIEW_BYTES, chunk = {
            Base64.getEncoder().encodeToString(if (tail == null) head else head + tail)
        }) {
            if (maximumBytes > 60 * 1024 || head.size.toLong() + (tail?.size ?: 0) > maximumBytes) return@submit null
            val encoder = Base64.getUrlEncoder().withoutPadding()
            val request = JSONArray().put("android-raw-preview-window-v1").put(byteCount).put(maximumBytes)
                .put(headBytes).put(tailBytes).put(head.size).put(tail?.size ?: JSONObject.NULL)
            request to JSONArray().put(encoder.encodeToString(preview.content.encodeToByteArray()))
                .put(encoder.encodeToString(preview.tailContent.encodeToByteArray())).put(preview.omittedByteCount)
        }
    }

    fun observeRawManifestStatus(
        context: Context,
        providerStatus: RawSnapshotStatus,
        request: RawSnapshotRequest,
        definitions: List<RawProviderTypeDefinition>,
        reports: Collection<RawTypeReport>,
        finalStatus: RawSnapshotStatus,
    ) {
        submit(context, Phase.RAW_MANIFEST_STATUS) {
            if (definitions.size > 128 || reports.size > 128 || request.selectedMetricIds.size > 256 ||
                definitions.sumOf { it.metricIds.size.toLong() } > 1024) return@submit null
            val types = (definitions.map { it.typeKey } + reports.map { it.typeKey }).distinct()
                .withIndex().associate { it.value to it.index }
            val metrics = (request.selectedMetricIds + definitions.flatMap { it.metricIds })
                .withIndex().associate { it.value to it.index }
            if (metrics.size > 256) return@submit null
            val inventory = JSONArray()
            definitions.forEach { definition -> inventory.put(JSONArray().put(types.getValue(definition.typeKey))
                .put(JSONArray(definition.metricIds.map(metrics::getValue)))) }
            val outcomes = JSONArray()
            reports.forEach { report -> outcomes.put(JSONArray().put(types.getValue(report.typeKey)).put(report.status.name)) }
            val frame = JSONArray().put("android-raw-manifest-status").put(providerStatus.name)
                .put(request.scope == RawSnapshotScope.SELECTED_RECORD_TYPES)
                .put(JSONArray(request.selectedMetricIds.map(metrics::getValue))).put(inventory).put(outcomes)
            frame to JSONArray().put(finalStatus.name)
        }
    }

    internal fun observeRawReportNormalization(
        context: Context,
        providerStatus: RawSnapshotStatus,
        request: RawSnapshotRequest,
        definitions: List<RawProviderTypeDefinition>,
        supplied: List<RawTypeReport>,
        normalized: Map<String, RawTypeReport>,
        effectiveStatus: RawSnapshotStatus,
        finalStatus: RawSnapshotStatus,
        providerIssueTypes: List<String>,
        generatedIssues: List<Pair<String, String?>>,
    ) {
        submit(context, Phase.RAW_REPORT_NORMALIZATION) {
            if (definitions.size > 128 || supplied.size > 256 || request.selectedMetricIds.size > 256 || generatedIssues.size > 512 ||
                definitions.sumOf { it.metricIds.size.toLong() } > 1024) return@submit null
            val types = (definitions.map { it.typeKey } + supplied.map { it.typeKey }).distinct()
                .withIndex().associate { it.value to it.index }
            val metrics = (request.selectedMetricIds + definitions.flatMap { it.metricIds })
                .withIndex().associate { it.value to it.index }
            if (types.size > 256 || metrics.size > 256) return@submit null
            val inventory = JSONArray()
            definitions.forEach { definition -> inventory.put(JSONArray().put(types.getValue(definition.typeKey))
                .put(JSONArray(definition.metricIds.map(metrics::getValue)))) }
            fun encode(report: RawTypeReport) = JSONArray().put(types.getValue(report.typeKey)).put(report.status.name)
            val frame = JSONArray().put("android-raw-report-issues").put(providerStatus.name)
                .put(request.scope == RawSnapshotScope.SELECTED_RECORD_TYPES)
                .put(JSONArray(request.selectedMetricIds.map(metrics::getValue))).put(inventory)
                .put(JSONArray(supplied.map(::encode))).put(JSONArray(providerIssueTypes.map(types::getValue)))
            val issues = JSONArray()
            generatedIssues.forEach { (code, type) ->
                issues.put(JSONArray().put(code).put(type?.let(types::getValue) ?: JSONObject.NULL))
            }
            val expected = JSONArray().put(effectiveStatus.name)
                .put(JSONArray(definitions.map { encode(normalized.getValue(it.typeKey)) })).put(finalStatus.name).put(issues)
            frame to expected
        }
    }

    internal fun observeRawProviderTermination(
        context: Context,
        events: List<String>,
        end: String,
        disposition: String,
        terminal: RawSnapshotStatus?,
    ) {
        submit(context, Phase.RAW_PROVIDER_TERMINATION) {
            if (events.size > 256) return@submit null
            val request = JSONArray().put("android-raw-provider-termination").put(JSONArray(events)).put(end)
            request to JSONArray().put(disposition).put(terminal?.name ?: JSONObject.NULL)
        }
    }

    internal fun observeRawRangeAdmission(
        context: Context,
        request: RawSnapshotRequest,
        behavior: RawRangeBehavior,
        start: RawInstant?,
        end: RawInstant?,
        admitted: Boolean,
    ) {
        submit(context, Phase.RAW_RANGE_ADMISSION) {
            fun encode(instant: RawInstant?): Any = instant?.let {
                JSONArray().put(it.epochSecondExact).put(it.nano)
            } ?: JSONObject.NULL
            val frame = JSONArray().put("android-raw-range-admission").put(behavior.name)
                .put(encode(request.startTime)).put(encode(request.endTime)).put(encode(start)).put(encode(end))
            frame to JSONArray().put(admitted)
        }
    }

    internal fun observeRawManifestAccounting(
        context: Context,
        definitions: Set<String>,
        records: List<RawAccountingRecord>,
        issues: List<String?>,
        manifest: RawSnapshotManifest,
    ) {
        submit(context, Phase.RAW_MANIFEST_ACCOUNTING) {
            if (definitions.size > 128 || records.size > 128 || issues.size > 128) return@submit null
            val medical = "medical_resource"
            val keys = (definitions + medical + records.flatMap { listOfNotNull(it.wire, it.endpoint, it.medicalCandidate) } +
                issues.filterNotNull()).sortedWith(RawJson.codePointComparator)
            val ranks = keys.withIndex().associate { it.value to it.index }
            fun optional(value: String?): Any = value?.let(ranks::getValue) ?: JSONObject.NULL
            val rows = JSONArray()
            records.forEach { record ->
                rows.put(JSONArray().put(ranks.getValue(record.wire)).put(optional(record.endpoint))
                    .put(optional(record.medicalCandidate)))
            }
            val frame = JSONArray().put("android-raw-manifest-accounting").put(ranks.getValue(medical))
                .put(JSONArray(definitions.map(ranks::getValue))).put(rows).put(JSONArray(issues.map(::optional)))
            val counts = JSONArray()
            manifest.typeCounts.forEach { count -> counts.put(JSONArray().put(ranks.getValue(count.wireType)).put(count.count)) }
            val reports = JSONArray()
            manifest.typeReports.forEach { report -> reports.put(JSONArray().put(ranks.getValue(report.typeKey))
                .put(report.recordCount).put(report.issueCount)) }
            frame to JSONArray().put(manifest.recordCount).put(manifest.issueCount).put(counts).put(reports)
        }
    }

    private fun submit(context: Context, phase: Phase, chunk: () -> String = { "" }, project: () -> Pair<JSONArray, Any>?) {
        if (!isEnabled || !phase.comparing.compareAndSet(false, true)) return
        scope.launch {
            try {
                val (request, expected) = project() ?: return@launch
                val status = HealthMdDailyShadowHost.forComposerDraftComparison(context).use { host ->
                    val reply = JSONObject(host.execute(request.toString(), chunk()))
                    val result = reply.opt("result")
                    when {
                        !reply.getBoolean("ok") -> "rejected"
                        result === JSONObject.NULL && expected === JSONObject.NULL -> "matched"
                        result is JSONArray && expected is JSONArray && result.toString() == expected.toString() -> "matched"
                        else -> "mismatch"
                    }
                }
                Log.d("ComposerDraftShadow", "${phase.label}:$status")
            } catch (_: Exception) {
                Log.d("ComposerDraftShadow", "${phase.label}:unavailable")
            } catch (_: LinkageError) {
                Log.d("ComposerDraftShadow", "${phase.label}:unavailable")
            } finally {
                phase.comparing.set(false)
            }
        }
    }
}
