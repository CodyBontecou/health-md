package com.healthmd.rawexport

import android.content.Context
import android.util.Log
import com.healthmd.BuildConfig
import com.healthmd.data.export.RawPreviewHost
import com.healthmd.data.scheduler.ScheduledProfileRefreshShadow
import com.healthmd.testing.TestMode
import java.io.File
import java.io.FilterOutputStream
import java.io.OutputStream
import java.security.DigestOutputStream
import java.security.MessageDigest
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collect
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private class ProviderProtocolException(message: String) : IllegalStateException(message)

class RawSnapshotExportOrchestrator(
    private val repository: RawHealthRepository,
    private val storage: RawExportStorage,
    private val spoolRoot: File,
    private val clock: () -> Instant = Instant::now,
    private val maxRecordsInMemory: Int = 512,
    private val observationContext: Context? = null,
) {
    constructor(
        context: Context,
        repository: RawHealthRepository,
        storage: RawExportStorage = NoBackupRawExportStorage(context),
        clock: () -> Instant = Instant::now,
    ) : this(repository, storage, File(context.noBackupFilesDir, "raw-export"), clock, observationContext = context)

    suspend fun export(inputRequest: RawSnapshotRequest): RawExportResult =
        writeSnapshot(inputRequest, manifestHost = null).storedResult()

    internal suspend fun exportPreview(inputRequest: RawSnapshotRequest, host: RawPreviewHost? = null): RawExportResult {
        if (!allowsSyntheticPreview()) return export(inputRequest)
        if (host != null) return writeSnapshot(inputRequest, host).storedResult()
        val context = observationContext ?: return export(inputRequest)
        return RawPreviewHost(context).use { writeSnapshot(inputRequest, it).storedResult() }
    }

    internal suspend fun renderPreview(inputRequest: RawSnapshotRequest, host: RawPreviewHost?): RawPreviewArtifact =
        if (host != null && allowsSyntheticPreview()) writeSnapshot(inputRequest, host, returnInMemory = true)
        else RawPreviewArtifact.Stored(export(inputRequest))

    private fun allowsSyntheticPreview(): Boolean =
        BuildConfig.SYNTHETIC_RAW_PREVIEW_SELECTION && TestMode.healthAuthorized && repository is SyntheticRawIntegrityRepository

    private fun RawPreviewArtifact.storedResult(): RawExportResult = (this as RawPreviewArtifact.Stored).result

    private suspend fun writeSnapshot(
        inputRequest: RawSnapshotRequest,
        manifestHost: RawPreviewHost?,
        returnInMemory: Boolean = false,
    ): RawPreviewArtifact {
        val exportContext = currentCoroutineContext()
        val checkCancellation = { exportContext.ensureActive() }
        checkCancellation()
        val request = inputRequest.copy(selectedMetricIds = inputRequest.selectedMetricIds.toSortedSet(RawJson.codePointComparator))
        val definitions = repository.typeDefinitions()
            .map { it.copy(metricIds = it.metricIds.toSortedSet(RawJson.codePointComparator)) }
            .sortedWith { left, right -> RawJson.codePointComparator.compare(left.typeKey, right.typeKey) }
        require(definitions.isNotEmpty()) { "Raw provider type inventory is empty" }
        require(definitions.map { it.typeKey }.distinct().size == definitions.size) { "Raw provider type keys must be unique" }
        val definitionsByKey = definitions.associateBy { it.typeKey }
        val created = clock()
        val capabilities = repository.capabilities().let {
            it.copy(
                grantedPermissions = it.grantedPermissions.toSortedSet(RawJson.codePointComparator),
                availableFeatures = it.availableFeatures.toSortedSet(RawJson.codePointComparator),
            )
        }
        val snapshotId = createSnapshotId(request, created, capabilities.providerId)
        val spoolDirectory = File(spoolRoot, "spool-$snapshotId")
        claimSpool(spoolDirectory)
        // Native pages may be as large as the bounded HTTP page limit. Flush each immediately;
        // retaining the Health Connect batch size here could multiply page-sized byte/text copies.
        val spoolBatchSize = if (capabilities.fidelityLevel == RawProviderFidelity.NATIVE_API_PAYLOAD) 1 else maxRecordsInMemory
        val spool = try {
            DiskBackedCanonicalSpool(spoolDirectory, spoolBatchSize)
        } catch (error: Throwable) {
            releaseSpool(spoolDirectory)
            throw error
        }
        val reports = linkedMapOf<String, RawTypeReport>()
        val suppliedReports = if (observationContext != null && ScheduledProfileRefreshShadow.isEnabled) {
            mutableListOf<RawTypeReport>()
        } else {
            null
        }
        val generatedReportIssues = if (suppliedReports != null && definitions.size <= 128) {
            mutableListOf<Pair<String, String?>>()
        } else {
            null
        }
        fun spoolReportIssue(issue: RawIssue, check: () -> Unit = {}) {
            spool.append(issue, check)
            if (generatedReportIssues != null && generatedReportIssues.size <= 512) {
                generatedReportIssues += issue.code to issue.recordType
            }
        }
        val observedIssueCounts = mutableMapOf<String, Long>()
        val providerEvents = if (manifestHost != null || suppliedReports != null) mutableListOf<String>() else null
        var deferReportPrecedence = manifestHost != null && generatedReportIssues != null
        fun applyCapturedReportPrecedence() {
            for (report in checkNotNull(suppliedReports)) {
                val first = reports.getValue(report.typeKey)
                reports[report.typeKey] = retainHigherSeverity(first, report)
            }
            deferReportPrecedence = false
        }
        fun observeTermination(end: String, disposition: String, terminal: RawSnapshotStatus? = null) {
            if (manifestHost == null && observationContext != null && providerEvents != null) {
                ScheduledProfileRefreshShadow.observeRawProviderTermination(
                    observationContext, providerEvents, end, disposition, terminal,
                )
            }
        }
        var providerFinalStatus: RawSnapshotStatus? = null
        var streamEnd = "closed"
        var providerContractIncomplete = false
        var sink: RawAtomicExportSink? = null
        try {
            try {
                repository.stream(request).collect { item ->
                    checkCancellation()
                    if (providerEvents != null && providerEvents.size <= RAW_PROVIDER_TERMINATION_EVENT_LIMIT) {
                        providerEvents += if (item is RawExportItem.Status) item.status.name else "item"
                    }
                    if (providerFinalStatus != null) {
                        throw ProviderProtocolException("Provider emitted output after its terminal status")
                    }
                    when (item) {
                        is RawExportItem.Record -> spool.append(item.record, checkCancellation)
                        is RawExportItem.Issue -> {
                            spool.append(item.issue, checkCancellation)
                            item.issue.recordType?.let { type ->
                                observedIssueCounts[type] = (observedIssueCounts[type] ?: 0) + 1
                            }
                        }
                        is RawExportItem.TypeReport -> {
                            if (deferReportPrecedence && checkNotNull(suppliedReports).size == RAW_PREVIEW_SUPPLIED_REPORT_LIMIT) {
                                applyCapturedReportPrecedence()
                            }
                            if (suppliedReports != null && suppliedReports.size <= RAW_PREVIEW_SUPPLIED_REPORT_LIMIT) {
                                suppliedReports += item.report
                            }
                            val prior = reports[item.report.typeKey]
                            reports[item.report.typeKey] = when {
                                prior == null -> item.report
                                deferReportPrecedence -> prior
                                else -> retainHigherSeverity(prior, item.report)
                            }
                            if (prior != null) {
                                providerContractIncomplete = true
                                spoolReportIssue(RawIssue("duplicate_type_report", "The provider emitted more than one report for a type.", RawIssueSeverity.ERROR, recordType = null), checkCancellation)
                            }
                        }
                        is RawExportItem.Status -> when (item.status) {
                            RawSnapshotStatus.PENDING, RawSnapshotStatus.RUNNING -> Unit
                            RawSnapshotStatus.CANCELLED -> throw CancellationException(item.message ?: "Raw export cancelled")
                            RawSnapshotStatus.COMPLETE, RawSnapshotStatus.PARTIAL, RawSnapshotStatus.FAILED -> providerFinalStatus = item.status
                        }
                    }
                }
            } catch (cancelled: CancellationException) {
                observeTermination("cancelled", "cancelled")
                throw cancelled
            } catch (protocol: ProviderProtocolException) {
                observeTermination("closed", "output-after-terminal")
                throw protocol
            } catch (_: Exception) {
                spool.append(
                    RawIssue(
                        code = "provider_stream_failed",
                        message = "Raw provider stream failed.",
                        severity = RawIssueSeverity.ERROR,
                        retryable = true,
                    ),
                )
                streamEnd = "failed"
            }

            checkCancellation()
            // A normal end without exactly one terminal provider status is incomplete, not partial.
            if (streamEnd == "closed" && providerFinalStatus == null) {
                observeTermination(streamEnd, "missing-terminal")
                error("Provider ended without a terminal raw export status")
            }
            val selectedTerminal = if (manifestHost != null && providerEvents != null) {
                selectRawPreviewProviderTerminal(manifestHost, providerEvents, streamEnd, providerFinalStatus)
            } else null
            val terminalStatus = selectedTerminal
                ?: if (streamEnd == "failed") RawSnapshotStatus.FAILED else checkNotNull(providerFinalStatus)
            observeTermination(streamEnd, "terminal", terminalStatus)
            val providerIssueTypes = if (generatedReportIssues != null) {
                definitions.map { it.typeKey }.filter(observedIssueCounts::containsKey)
            } else {
                emptyList()
            }
            val unknownReportKeys = reports.keys - definitionsByKey.keys
            if (unknownReportKeys.isNotEmpty()) providerContractIncomplete = true
            val effectiveTerminalStatus = if (providerContractIncomplete && terminalStatus != RawSnapshotStatus.FAILED) {
                RawSnapshotStatus.PARTIAL
            } else {
                terminalStatus
            }
            val selectedReports = if (deferReportPrecedence) {
                selectRawPreviewReports(
                    checkNotNull(manifestHost), terminalStatus, effectiveTerminalStatus, request, definitions,
                    checkNotNull(suppliedReports), providerIssueTypes, checkNotNull(generatedReportIssues).size, unknownReportKeys.size,
                )
            } else null
            if (selectedReports != null) {
                val missingMessages = selectedReports.issues.filter { it.code == "type_report_missing" }
                    .associate { it.recordType to it.message }
                for ((rank, definition) in definitions.withIndex()) {
                    checkCancellation()
                    val status = selectedReports.statuses[rank]
                    reports[definition.typeKey] = selectedReports.winners[rank]?.bindDefinition(definition, status)
                        ?: definition.report(status, missingMessages[definition.typeKey])
                }
                unknownReportKeys.forEach(reports::remove)
                selectedReports.issues.forEach { spoolReportIssue(it, checkCancellation) }
            } else {
                if (deferReportPrecedence) applyCapturedReportPrecedence()
                for (definition in definitions) {
                    checkCancellation()
                    val supplied = reports[definition.typeKey]
                    if (supplied == null) {
                        if (isSelected(definition, request)) {
                            val message = "The provider did not emit the required type report."
                            spoolReportIssue(RawIssue("type_report_missing", message, RawIssueSeverity.ERROR, definition.typeKey))
                            observedIssueCounts[definition.typeKey] = (observedIssueCounts[definition.typeKey] ?: 0) + 1
                            reports[definition.typeKey] = definition.report(RawTypeStatus.READ_ERROR, message)
                        } else {
                            reports[definition.typeKey] = definition.report(RawTypeStatus.NOT_SELECTED)
                        }
                    } else {
                        val selected = isSelected(definition, request)
                        val resolvedStatus = if (selected && supplied.status == RawTypeStatus.NOT_SELECTED) {
                            val message = "The provider marked a scope-selected type as not selected."
                            spoolReportIssue(RawIssue("invalid_type_status", message, RawIssueSeverity.ERROR, definition.typeKey))
                            observedIssueCounts[definition.typeKey] = (observedIssueCounts[definition.typeKey] ?: 0) + 1
                            RawTypeStatus.READ_ERROR
                        } else {
                            supplied.status
                        }
                        reports[definition.typeKey] = supplied.bindDefinition(definition, resolvedStatus)
                    }
                }
                unknownReportKeys.sortedWith(RawJson.codePointComparator).forEach { key ->
                    reports.remove(key)
                    // There can be no matching retained report, so this is a global issue by contract.
                    spoolReportIssue(RawIssue("unknown_type_report", "The provider emitted a report outside its declared capability inventory.", RawIssueSeverity.ERROR, recordType = null), checkCancellation)
                }
                reports.values.forEach { report ->
                    checkCancellation()
                    if (report.status != RawTypeStatus.EXPORTED && report.status != RawTypeStatus.NOT_SELECTED &&
                        (observedIssueCounts[report.typeKey] ?: 0L) == 0L
                    ) {
                        spoolReportIssue(
                            RawIssue(
                                code = "type_status_issue_missing",
                                message = "A non-exported type status did not include its required structured issue.",
                                severity = RawIssueSeverity.ERROR,
                                recordType = report.typeKey,
                            ),
                            checkCancellation,
                        )
                        observedIssueCounts[report.typeKey] = 1
                    }
                }

                if (terminalStatus == RawSnapshotStatus.PARTIAL) {
                    spoolReportIssue(
                        RawIssue(
                            code = "provider_partial_status",
                            message = "The provider completed with an explicit partial status.",
                            severity = RawIssueSeverity.ERROR,
                            recordType = null,
                        ),
                        checkCancellation,
                    )
                }
            }
            val selectedStatus = selectedReports?.finalStatus ?: manifestHost?.let {
                selectRawPreviewManifestStatus(it, effectiveTerminalStatus, request, definitions, reports.values)
            }
            val finalStatus = selectedStatus
                ?: resolveFinalStatus(effectiveTerminalStatus, request, reports.values, definitions, definitionsByKey)
            check(finalStatus in FINAL_ARTIFACT_STATUSES) { "Transient status cannot be promoted: $finalStatus" }
            observationContext?.let { context ->
                if (manifestHost == null) ScheduledProfileRefreshShadow.observeRawManifestStatus(
                    context, effectiveTerminalStatus, request, definitions, reports.values, finalStatus,
                )
                if (manifestHost == null && suppliedReports != null && generatedReportIssues != null) {
                    ScheduledProfileRefreshShadow.observeRawReportNormalization(
                        context, terminalStatus, request, definitions, suppliedReports, reports, effectiveTerminalStatus, finalStatus,
                        providerIssueTypes, generatedReportIssues,
                    )
                }
            }
            spool.prepare(checkCancellation)

            val header = RawSnapshotHeader(
                snapshotId = snapshotId,
                createdAt = RawInstant(created.epochSecond, created.nano),
                request = request,
                capabilities = capabilities,
            )
            val artifactDigest = MessageDigest.getInstance("SHA-256")
            val stored = lazy {
                val partial = storage.openPartial(snapshotId, request.format)
                sink = partial
                CountingOutputStream(DigestOutputStream(partial.output, artifactDigest))
            }
            val writeStored: (String) -> Unit = { stored.value.utf8(it) }
            val logicalDigest = MessageDigest.getInstance("SHA-256")
            val integrity = RawSnapshotIntegrityShadow.start(observationContext, repository)
            val integrityFrame = if (manifestHost != null) RawSnapshotIntegrityFrame() else integrity?.frame
            val previewDocument = if (manifestHost != null &&
                spool.recordCount <= RAW_PREVIEW_INTEGRITY_ROW_LIMIT && spool.issueCount <= RAW_PREVIEW_INTEGRITY_ROW_LIMIT
            ) RawPreviewDocument(writeStored) else null
            if (previewDocument == null || !returnInMemory) stored.value
            val write = previewDocument?.let { it::append } ?: writeStored
            val typeCounts = linkedMapOf<String, Long>()
            val reportRecordCounts = mutableMapOf<String, Long>()
            val reportIssueCounts = mutableMapOf<String, Long>()
            val accountingLimit = RAW_PREVIEW_ACCOUNTING_MAXIMUM_ROWS
            val selectAccounting = manifestHost != null && definitions.size <= accountingLimit &&
                spool.recordCount <= accountingLimit && spool.issueCount <= accountingLimit
            val compareAccounting = selectAccounting ||
                (manifestHost == null && observationContext != null && ScheduledProfileRefreshShadow.isEnabled)
            val observedRecords = if (compareAccounting) mutableListOf<RawAccountingRecord>() else null
            val observedIssues = if (compareAccounting) mutableListOf<String?>() else null

            fun logical(kind: String, canonical: String) {
                logicalDigest.update(kind.toByteArray(Charsets.UTF_8))
                logicalDigest.update(0)
                logicalDigest.update(canonical.toByteArray(Charsets.UTF_8))
                logicalDigest.update('\n'.code.toByte())
                if (kind == "issue") integrityFrame?.issue(canonical)
            }
            fun countRecord(wire: String, endpoint: String?, medicalCandidate: String?) {
                typeCounts[wire] = (typeCounts[wire] ?: 0L) + 1
                val subtype = medicalCandidate?.takeIf(definitionsByKey::containsKey)
                val typeKey = endpoint ?: subtype ?: wire
                reportRecordCounts[typeKey] = (reportRecordCounts[typeKey] ?: 0L) + 1
            }
            fun account(record: RawRecord, canonical: String) {
                integrityFrame?.record(record, canonical)
                val endpoint = record.providerPayload?.endpointKey
                val candidate = if (endpoint == null && record.wireType == "medical_resource") {
                    record.medicalResourceReportCandidate()
                } else null
                if (!selectAccounting) countRecord(record.wireType, endpoint, candidate)
                if (observedRecords != null && observedRecords.size <= accountingLimit) {
                    observedRecords += RawAccountingRecord(record.wireType, endpoint, candidate)
                }
            }
            fun countIssue(type: String?) {
                type?.let { typeKey ->
                    reportIssueCounts[typeKey] = (reportIssueCounts[typeKey] ?: 0L) + 1
                }
            }
            fun account(issue: RawIssue) {
                if (!selectAccounting) countIssue(issue.recordType)
                if (observedIssues != null && observedIssues.size <= accountingLimit) observedIssues += issue.recordType
            }

            val headerJson = RawJson.canonical(RawJson.codec.encodeToJsonElement(RawSnapshotHeader.serializer(), header))
            val logicalHeaderJson = RawJson.canonical(
                RawJson.codec.encodeToJsonElement(
                    RawSnapshotHeader.serializer(),
                    header.copy(request = header.request.copy(format = RawExportFormat.JSON)),
                ),
            )
            logical("header", logicalHeaderJson)
            when (request.format) {
                RawExportFormat.JSON -> {
                    write("{\"header\":$headerJson,\"records\":[")
                    var first = true
                    spool.forEachRecord(checkCancellation) { record ->
                        checkCancellation()
                        val canonical = RawJson.canonicalRecord(record)
                        if (!first) write(",")
                        first = false
                        write(canonical)
                        logical("record", canonical)
                        account(record, canonical)
                        checkCancellation()
                    }
                    write("],\"issues\":[")
                    first = true
                    spool.forEachIssue(checkCancellation) { issue ->
                        checkCancellation()
                        val canonical = RawJson.canonical(RawJson.codec.encodeToJsonElement(RawIssue.serializer(), issue))
                        if (!first) write(",")
                        first = false
                        write(canonical)
                        logical("issue", canonical)
                        account(issue)
                        checkCancellation()
                    }
                    write("],\"manifest\":")
                }
                RawExportFormat.NDJSON -> {
                    write(envelope("header", "header", headerJson) + "\n")
                    spool.forEachRecord(checkCancellation) { record ->
                        checkCancellation()
                        val canonical = RawJson.canonicalRecord(record)
                        write(envelope("record", "record", canonical) + "\n")
                        logical("record", canonical)
                        account(record, canonical)
                        checkCancellation()
                    }
                    spool.forEachIssue(checkCancellation) { issue ->
                        checkCancellation()
                        val canonical = RawJson.canonical(RawJson.codec.encodeToJsonElement(RawIssue.serializer(), issue))
                        write(envelope("issue", "issue", canonical) + "\n")
                        logical("issue", canonical)
                        account(issue)
                        checkCancellation()
                    }
                }
            }

            val selectedAccounting = if (selectAccounting) {
                val records = checkNotNull(observedRecords)
                val issues = checkNotNull(observedIssues)
                val selected = selectRawPreviewManifestAccounting(
                    checkNotNull(manifestHost), definitionsByKey.keys, records, issues, spool.recordCount, spool.issueCount,
                )
                if (selected == null) {
                    records.forEach { countRecord(it.wire, it.endpoint, it.medicalCandidate) }
                    issues.forEach(::countIssue)
                }
                selected
            } else null
            val resolvedReports = reports.values.map { report ->
                checkCancellation()
                val selectedCounts = selectedAccounting?.reportCounts?.getValue(report.typeKey)
                report.copy(
                    recordCount = selectedCounts?.first ?: reportRecordCounts[report.typeKey] ?: 0,
                    issueCount = selectedCounts?.second ?: reportIssueCounts[report.typeKey] ?: 0,
                )
            }.sortedWith { left, right -> RawJson.codePointComparator.compare(left.typeKey, right.typeKey) }
            val logicalChecksum = logicalDigest.digest().hex()
            val completed = clock()
            val unsigned = RawSnapshotManifest(
                snapshotId = snapshotId,
                status = finalStatus,
                completedAt = RawInstant(completed.epochSecond, completed.nano),
                recordCount = selectedAccounting?.recordCount ?: spool.recordCount,
                issueCount = selectedAccounting?.issueCount ?: spool.issueCount,
                duplicateCount = spool.duplicateCount,
                identityCollisionCount = spool.identityCollisionCount,
                typeCounts = selectedAccounting?.typeCounts ?: typeCounts.entries.sortedWith { left, right -> RawJson.codePointComparator.compare(left.key, right.key) }
                    .map { RawTypeCount(it.key, it.value) },
                typeReports = resolvedReports,
                logicalChecksumSha256 = logicalChecksum,
                manifestChecksumSha256 = "",
            )
            if (manifestHost == null && observationContext != null && observedRecords != null && observedIssues != null) {
                ScheduledProfileRefreshShadow.observeRawManifestAccounting(
                    observationContext, definitionsByKey.keys, observedRecords, observedIssues, unsigned,
                )
            }
            checkCancellation()
            val nativeHash = RawJson.manifestHash(unsigned)
            val selectedHash = manifestHost?.let {
                checkNotNull(integrityFrame).selectPreviewManifestHash(it, headerJson, unsigned, nativeHash)
            }
            val manifest = unsigned.copy(manifestChecksumSha256 = selectedHash ?: nativeHash)
            val manifestJson = RawJson.canonical(RawJson.codec.encodeToJsonElement(RawSnapshotManifest.serializer(), manifest))
            checkCancellation()
            if (request.format == RawExportFormat.JSON) {
                write(manifestJson + "}")
            } else {
                write(envelope("manifest", "manifest", manifestJson) + "\n")
            }
            if (manifestHost != null) {
                if (previewDocument == null) Log.d("ComposerDraftShadow", "raw-preview-document:bounded")
                else {
                    val selected = previewDocument.select(
                        manifestHost, checkNotNull(integrityFrame), request.format, headerJson, manifestJson,
                    )
                    if (selected != null) {
                        if (returnInMemory) {
                            checkCancellation()
                            check(!stored.isInitialized())
                            Log.d("ComposerDraftShadow", "raw-preview-in-memory:selected")
                            return RawPreviewArtifact.InMemory(
                                snapshotId, request.format, manifest.status, selected.content, selected.byteCount.toLong(),
                            )
                        }
                        writeStored(selected.content)
                    } else previewDocument.flush()
                }
            }
            checkCancellation()
            val counting = stored.value
            counting.flush()
            val partial = checkNotNull(sink)
            partial.close()
            checkCancellation()
            val bytes = counting.count
            val artifactChecksum = artifactDigest.digest().hex()
            val expectation = RawPromotionExpectation(bytes, artifactChecksum)
            checkCancellation() // The last check before storage enters cancellation-aware promotion.
            val receipt = partial.promote(expectation, checkCancellation)
            check(receipt.byteCount == bytes && receipt.checksumSha256 == artifactChecksum) {
                "Storage promotion receipt does not identify the completed partial."
            }
            checkCancellation()
            integrity?.published(headerJson, manifestJson, manifest)
            return RawPreviewArtifact.Stored(RawExportResult(
                snapshotId = snapshotId,
                finalLocation = receipt.location,
                format = request.format,
                manifest = manifest.copy(artifactChecksumSha256 = artifactChecksum),
                artifactChecksumSha256 = artifactChecksum,
                bytesWritten = bytes,
            ))
        } catch (cancelled: CancellationException) {
            sink?.abort()
            throw cancelled
        } catch (error: Throwable) {
            sink?.abort()
            throw error
        } finally {
            spool.close()
            releaseSpool(spoolDirectory)
        }
    }

    private fun retainHigherSeverity(first: RawTypeReport, second: RawTypeReport): RawTypeReport {
        val firstRank = TYPE_STATUS_PRECEDENCE.getValue(first.status)
        val secondRank = TYPE_STATUS_PRECEDENCE.getValue(second.status)
        return if (secondRank > firstRank) second else first
    }

    private fun resolveFinalStatus(
        providerStatus: RawSnapshotStatus,
        request: RawSnapshotRequest,
        reports: Collection<RawTypeReport>,
        definitions: List<RawProviderTypeDefinition>,
        definitionsByKey: Map<String, RawProviderTypeDefinition>,
    ): RawSnapshotStatus {
        if (providerStatus == RawSnapshotStatus.FAILED) return RawSnapshotStatus.FAILED
        val knownMetrics = definitions.flatMap { it.metricIds }.toSet()
        val unknownSelection = request.scope == RawSnapshotScope.SELECTED_RECORD_TYPES &&
            request.selectedMetricIds.any { it !in knownMetrics }
        val incompleteReport = reports.any { report ->
            when (request.scope) {
                RawSnapshotScope.SELECTED_RECORD_TYPES -> {
                    val selected = definitionsByKey[report.typeKey]?.let { isSelected(it, request) } == true
                    selected && report.status != RawTypeStatus.EXPORTED
                }
                RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA ->
                    report.status == RawTypeStatus.READ_ERROR || report.status == RawTypeStatus.HISTORY_PERMISSION_MISSING
            }
        }
        return if (providerStatus == RawSnapshotStatus.PARTIAL || unknownSelection || incompleteReport) {
            RawSnapshotStatus.PARTIAL
        } else {
            RawSnapshotStatus.COMPLETE
        }
    }

    private fun isSelected(definition: RawProviderTypeDefinition, request: RawSnapshotRequest): Boolean =
        request.scope == RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA ||
            definition.metricIds.any(request.selectedMetricIds::contains)

    private fun RawTypeReport.bindDefinition(definition: RawProviderTypeDefinition, status: RawTypeStatus) = copy(
        typeKey = definition.typeKey,
        wireType = definition.wireType,
        providerId = definition.providerId,
        status = status,
        permission = definition.permission,
        feature = definition.feature,
        rangeBehavior = definition.rangeBehavior,
        pagination = definition.pagination,
        serverAggregation = definition.serverAggregation,
    )

    private fun RawProviderTypeDefinition.report(status: RawTypeStatus, message: String? = null) = RawTypeReport(
        typeKey = typeKey,
        wireType = wireType,
        providerId = providerId,
        status = status,
        permission = permission,
        feature = feature,
        rangeBehavior = rangeBehavior,
        pagination = pagination,
        serverAggregation = serverAggregation,
        message = message,
    )

    private fun RawRecord.medicalResourceReportCandidate(): String? {
        val label = fields["medicalResourceType"]?.jsonObject?.get("label")?.jsonPrimitive?.content
        return label?.let { "medical_resource/$it" }
    }

    private fun createSnapshotId(request: RawSnapshotRequest, created: Instant, providerId: String): String {
        val logicalRequest = request.copy(format = RawExportFormat.JSON)
        val requestJson = RawJson.canonical(RawJson.codec.encodeToJsonElement(RawSnapshotRequest.serializer(), logicalRequest))
        val providerLine = if (providerId == "health_connect") "" else "provider:$providerId\n"
        return RawJson.sha256("v1\n$providerLine${created.epochSecond}:${created.nano}\n$requestJson").take(32)
    }

    private fun envelope(kind: String, field: String, canonicalValue: String): String =
        RawJson.canonical(JsonObject(mapOf("kind" to JsonPrimitive(kind), field to RawJson.codec.parseToJsonElement(canonicalValue))))

    private class CountingOutputStream(output: OutputStream) : FilterOutputStream(output) {
        var count: Long = 0; private set
        override fun write(value: Int) { out.write(value); count++ }
        override fun write(buffer: ByteArray, offset: Int, length: Int) { out.write(buffer, offset, length); count += length }
        fun utf8(value: String) = write(value.toByteArray(Charsets.UTF_8))
    }

    private fun ByteArray.hex(): String = joinToString("") { "%02x".format(it) }

    companion object {
        private val FINAL_ARTIFACT_STATUSES = setOf(RawSnapshotStatus.COMPLETE, RawSnapshotStatus.PARTIAL, RawSnapshotStatus.FAILED)
        private val TYPE_STATUS_PRECEDENCE = mapOf(
            RawTypeStatus.EXPORTED to 0,
            RawTypeStatus.HISTORY_PERMISSION_MISSING to 1,
            RawTypeStatus.READ_ERROR to 2,
            RawTypeStatus.PERMISSION_NOT_GRANTED to 3,
            RawTypeStatus.FEATURE_UNAVAILABLE to 4,
            RawTypeStatus.UNSUPPORTED_BY_PROVIDER to 5,
            RawTypeStatus.NOT_SELECTED to 6,
        )
        private val spoolLock = Any()
        private val activeSpools = mutableSetOf<String>()

        /** New-process runs remove abandoned installation-private spools; concurrent live runs are retained. */
        private fun claimSpool(directory: File) = synchronized(spoolLock) {
            val path = directory.absolutePath
            directory.parentFile?.listFiles()
                ?.filter { it.isDirectory && it.name.startsWith("spool-") && it.absolutePath !in activeSpools }
                ?.forEach { check(it.deleteRecursively()) { "Unable to clean an abandoned raw export spool." } }
            activeSpools += path
        }

        private fun releaseSpool(directory: File) = synchronized(spoolLock) {
            activeSpools -= directory.absolutePath
        }
    }
}
