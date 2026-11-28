package com.healthmd.data.storage

import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.DailyNoteInjector
import com.healthmd.data.export.ForegroundScopedNightNoteShadow
import com.healthmd.data.export.ScopedNightPatchInput
import com.healthmd.data.export.PreparedWakeDateDailyNote
import com.healthmd.data.export.QualifiedWakeDateV6NoteShadow
import com.healthmd.data.export.IndividualEntryExporter
import com.healthmd.data.export.InjectionResult
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.MarkdownMerger
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.domain.exportengine.AnalyticalV7FolderObserver
import com.healthmd.domain.exportengine.AnalyticalV7FolderOperation
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow
import com.healthmd.domain.exportengine.QualifiedForegroundSparseV5Shadow
import com.healthmd.domain.exportengine.QualifiedForegroundV5BoundShadow
import com.healthmd.domain.exportengine.QualifiedWakeDateV6PreviewShadow
import com.healthmd.domain.exportengine.V5DestinationFile
import com.healthmd.domain.exportengine.V5DestinationObserver
import com.healthmd.domain.exportengine.V5DestinationObservation
import com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.DailyAggregateExportIds
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.DailyAggregateTypeScriptShadowObserver
import com.healthmd.domain.exportengine.ExportArtifactPlanItem
import com.healthmd.domain.exportengine.artifactIdHex
import com.healthmd.domain.exportengine.artifactMediaType
import com.healthmd.domain.exportengine.sha256Hex as shadowArtifactSha256Hex
import com.healthmd.domain.exportengine.FolderPreviewPlanCandidate
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.dailyAggregatePlanFromContents
import com.healthmd.domain.exportengine.portableArtifactPathKey
import com.healthmd.domain.exportengine.validateRelativePath
import com.healthmd.domain.exportengine.frozenCopy
import com.healthmd.domain.exportengine.immutableWakeDateSource
import com.healthmd.domain.exportengine.orderedWakeDateSummaryFormats
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.exportengine.ExportArtifactPlan
import com.healthmd.domain.exportengine.ExportArtifactWriteMode
import com.healthmd.domain.exportengine.ExportCommitBarrier
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.LocalDailyAggregatePlanningResult
import com.healthmd.domain.exportengine.QualifiedScheduledFolderTypeScriptShadow
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePinCodec
import com.healthmd.domain.exportengine.ExportEnginePinPlanner
import com.healthmd.domain.exportengine.ProductionDailyAggregateNativePlanBuilder
import com.healthmd.domain.exportengine.ShadowExportDiagnosticSink
import com.healthmd.domain.exportengine.V5BoundShadowObserver
import com.healthmd.domain.exportengine.isFatalExportEngineFailure
import com.healthmd.domain.model.CompatibilitySchemaProfile
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportPreviewDay
import com.healthmd.domain.model.ExportPreviewFile
import com.healthmd.domain.model.ExportPreviewIssue
import com.healthmd.domain.model.ExportPreviewIssueKind
import com.healthmd.domain.model.ExportPreviewSideEffect
import com.healthmd.domain.model.ExportPreviewSideEffectAction
import com.healthmd.domain.model.ExportPreviewSideEffectType
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.DailyRecordSchemaProfile
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.WriteMode as SettingsWriteMode
import com.healthmd.domain.repository.DurableScheduledFolderOperationStart
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.ExportMode
import com.healthmd.domain.exportengine.QualifiedForegroundTypeScriptShadow
import com.healthmd.rawexport.allowsInteractiveRouteConsent
import java.nio.charset.StandardCharsets
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import java.util.Collections
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlin.coroutines.coroutineContext

class ExportRepositoryImpl(
    private val fileExportManager: FileExportManager,
    private val markdownExporter: MarkdownExporter,
    private val jsonExporter: JsonExporter,
    private val csvExporter: CsvExporter,
    private val obsidianBasesExporter: ObsidianBasesExporter,
    private val settingsRepository: SettingsRepository,
    private val scheduledFolderJournalStore: ScheduledFolderExportJournalStore? = null,
    private val diagnosticSink: ShadowExportDiagnosticSink = ShadowExportDiagnosticSink { },
    typeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    scheduledFolderTypeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    foregroundRichSummaryTypeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    foregroundSparseV5TypeScriptShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    foregroundV5BoundShadowObserver: V5BoundShadowObserver? = null,
    wakeDateV6PreviewShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val foregroundCapturedV5ShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val dailyAggregatePlanner: LocalDailyAggregateExportPlanner =
        AndroidDailyAggregateExportPlanner(
            nativePlanner = ProductionDailyAggregateNativePlanBuilder(
                markdownExporter = markdownExporter,
                jsonExporter = jsonExporter,
                csvExporter = csvExporter,
                obsidianBasesExporter = obsidianBasesExporter,
            ),
            diagnosticSink = diagnosticSink,
            typeScriptShadowObserver = typeScriptShadowObserver,
            scheduledFolderTypeScriptShadowObserver = scheduledFolderTypeScriptShadowObserver,
            foregroundRichSummaryTypeScriptShadowObserver = foregroundRichSummaryTypeScriptShadowObserver,
            foregroundSparseV5TypeScriptShadowObserver = foregroundSparseV5TypeScriptShadowObserver,
            foregroundV5BoundShadowObserver = foregroundV5BoundShadowObserver,
            wakeDateV6PreviewShadowObserver = wakeDateV6PreviewShadowObserver,
            foregroundCapturedV5ShadowObserver = foregroundCapturedV5ShadowObserver,
        ),
    /** Evidence only; absent by default and never selects a destination write plan. */
    private val legacyForegroundShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val legacyForegroundShadowIds: DailyAggregateExportIdSource = DailyAggregateExportIdSource {
        DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString())
    },
    /** APPEND-only evidence; does not activate the existing overwrite diagnostic seam. */
    private val legacyForegroundAppendShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    /** Raw generated payload comparison; ordinary UPDATE remains exclusively native-owned. */
    private val legacyForegroundUpdatePayloadShadowObserver: DailyAggregateTypeScriptShadowObserver? = null,
    private val legacyForegroundUpdatePayloadShadowIds: DailyAggregateExportIdSource = DailyAggregateExportIdSource {
        DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString())
    },
    private val foregroundScopedNightNoteShadow: ForegroundScopedNightNoteShadow? = null,
    private val folderPreviewPlanCandidate: FolderPreviewPlanCandidate? = null,
    private val analyticalV7FolderObserver: AnalyticalV7FolderObserver? = null,
    private val v5DestinationObserver: V5DestinationObserver? = null,
    private val syntheticV5PreviewCandidate: () -> FolderPreviewPlanCandidate? = { null },
    private val syntheticV6PreviewCandidate: () -> FolderPreviewPlanCandidate? = { null },
    private val syntheticV7PreviewCandidate: () -> FolderPreviewPlanCandidate? = { null },
) : ExportRepository {

    private val dailyNoteInjector = DailyNoteInjector()
    private val individualEntryExporter = IndividualEntryExporter()
    private val markdownMerger = MarkdownMerger()
    private val stagedScheduledFolderOperations = mutableMapOf<String, StagedScheduledFolderOperation>()

    override suspend fun exportHealthData(data: HealthData, settings: ExportSettings): Boolean {
        if (settings.hasWakeDateNote()) return exportWakeDateNote(data, settings)
        val (frozenData, frozenSettings) = try { freezeNightNoteInput(data, settings) }
        catch (error: Throwable) { rethrowCancellationOrFatal(error); return false }
        return exportCapturedHealthData(frozenData, frozenSettings)
    }

    private suspend fun exportCapturedHealthData(data: HealthData, settings: ExportSettings): Boolean {
        val folderUri = settingsRepository.getExportFolderUri() ?: return false
        if (settings.selectedExportFormats.isEmpty()) return false
        return QualifiedWakeDateV6PreviewShadow.withResolvedFolderWrite(folderUri, data) { compareAfterWrite ->
            planAndCommitCapturedHealthData(folderUri, data, settings, compareAfterWrite)
        }
    }

    private suspend fun planAndCommitCapturedHealthData(
        folderUri: String, data: HealthData, settings: ExportSettings, compareAfterWrite: Boolean,
    ): Boolean {
        val selection = try {
            dailyAggregatePlanner.planForPublication(data, settings)
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return false
        }
        return when (selection) {
            LocalDailyAggregatePlanningResult.Legacy ->
                exportLegacy(folderUri, data, settings)
            is LocalDailyAggregatePlanningResult.Failed -> false
            is LocalDailyAggregatePlanningResult.Planned -> {
                if (compareAfterWrite) coroutineContext.ensureActive()
                val published = commitPlanAndIndividualEntries(folderUri, data, settings, selection.plan)
                if (published && compareAfterWrite) QualifiedWakeDateV6PreviewShadow.comparePublishedFolderWrite(selection.plan)
                if (published) {
                    try {
                        selection.compareAfterPublication?.invoke()
                    } catch (_: CancellationException) {
                        // A publication diagnostic cannot undo the native writes.
                    }
                }
                published
            }
        }
    }

    override suspend fun beginDurableScheduledFolderOperation(
        operationId: String,
        dates: List<LocalDate>,
        settings: ExportSettings,
        settingsSnapshotJson: String,
        requireExistingJournal: Boolean,
    ): DurableScheduledFolderOperationStart {
        val store = scheduledFolderJournalStore ?: return DurableScheduledFolderOperationStart.Failed
        val identity = durableIdentity(operationId, dates, settings, settingsSnapshotJson)
            ?: return DurableScheduledFolderOperationStart.Failed
        return when (val loaded = store.load(operationId)) {
            ScheduledFolderJournalLoad.Corrupt -> DurableScheduledFolderOperationStart.Failed
            ScheduledFolderJournalLoad.Missing -> if (requireExistingJournal) {
                DurableScheduledFolderOperationStart.Failed
            } else {
                startCapturing(store, identity, mayCompareFreshCapture = true)
            }
            is ScheduledFolderJournalLoad.Found -> {
                if (!identity.matches(loaded.journal) ||
                    (loaded.journal.phase == ScheduledFolderJournalPhase.READY &&
                        !loaded.journal.canResume(identity.ownerDates))
                ) {
                    DurableScheduledFolderOperationStart.Failed
                } else if (loaded.journal.phase == ScheduledFolderJournalPhase.CAPTURING) {
                    startCapturing(store, identity, mayCompareFreshCapture = false)
                } else {
                    DurableScheduledFolderOperationStart.Resumed(
                        executeDurableJournal(store, loaded.journal, dates),
                    )
                }
            }
        }
    }

    override suspend fun hasResumableDurableScheduledFolderOperation(
        operationId: String,
        dates: List<LocalDate>,
        settings: ExportSettings,
        settingsSnapshotJson: String,
    ): Boolean {
        val store = scheduledFolderJournalStore ?: return false
        val identity = durableIdentity(operationId, dates, settings, settingsSnapshotJson) ?: return false
        val loaded = store.load(operationId)
        return loaded is ScheduledFolderJournalLoad.Found &&
            loaded.journal.phase == ScheduledFolderJournalPhase.READY &&
            identity.matches(loaded.journal) &&
            loaded.journal.canResume(identity.ownerDates)
    }

    override suspend fun stageDurableScheduledFolderDay(
        operationId: String,
        data: HealthData,
        settings: ExportSettings,
    ): Boolean {
        val stage = stagedScheduledFolderOperations[operationId] ?: return false
        if (data.date !in stage.dates || stage.plans.containsKey(data.date)) return false
        val selection = try {
            if (stage.mayCompareCreatedCapture) {
                QualifiedScheduledFolderTypeScriptShadow.withCreatedCapture(
                    operationId, stage.dates, data.date, stage.identity.enginePinJson, settings,
                ) { dailyAggregatePlanner.plan(data, settings) }
            } else {
                dailyAggregatePlanner.plan(data, settings)
            }
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return false
        }
        val pin = settings.executionEnginePin ?: return false
        if (selection !is LocalDailyAggregatePlanningResult.Planned ||
            selection.mode == ExportEngineMode.legacy ||
            selection.mode != pin.engine ||
            selection.plan.profile != pin.profile ||
            selection.plan.items.isEmpty() ||
            selection.plan.items.any { it.writeMode != ExportArtifactWriteMode.overwrite }
        ) return false
        stage.plans[data.date] = selection.plan
        return true
    }

    override suspend fun finishDurableScheduledFolderOperation(
        operationId: String,
        dates: List<LocalDate>,
        failedDateDetails: List<FailedDateDetail>,
        wasCancelled: Boolean,
    ): ExportResult {
        val store = scheduledFolderJournalStore
        val stage = stagedScheduledFolderOperations.remove(operationId)
        if (store == null || stage == null || stage.dates != dates.distinct().sorted()) {
            return durableFailure(dates, operationId, wasCancelled)
        }
        if (wasCancelled) {
            store.discard(operationId)
            return durableFailure(
                dates = dates,
                operationId = null,
                wasCancelled = true,
                freshCaptureRetryDates = dates.toSet(),
            )
        }

        val failures = failedDateDetails
            .filter { it.date in stage.dates && it.date !in stage.plans }
            .associateBy { it.date }
            .toMutableMap()
        stage.dates.filter { it !in stage.plans && it !in failures }.forEach { date ->
            failures[date] = FailedDateDetail(date, ExportFailureReason.UNKNOWN)
        }
        val journal = stage.identity.toJournal(
            phase = ScheduledFolderJournalPhase.READY,
            days = stage.plans.entries.sortedBy { it.key }.map { (date, plan) ->
                ScheduledFolderJournalDay(
                    ownerDate = date.toString(),
                    artifacts = plan.items.map { item ->
                        ScheduledFolderJournalArtifact(
                            artifactId = item.artifactId,
                            relativePath = item.relativePath,
                            stagingRelativePath = durableStagingPath(
                                item.relativePath,
                                item.artifactId,
                            ),
                            mediaType = item.mediaType,
                            byteCount = item.byteCount.toInt(),
                            sha256 = item.sha256,
                            contentBase64 = Base64.getEncoder().encodeToString(item.content),
                        )
                    },
                )
            },
            failures = failures.values.sortedBy { it.date }.map { failure ->
                ScheduledFolderJournalFailure(
                    ownerDate = failure.date.toString(),
                    reason = failure.reason.name,
                )
            },
        )
        if (!store.save(journal)) return durableFailure(dates, operationId)
        return executeDurableJournal(store, journal, dates)
    }

    override suspend fun discardDurableScheduledFolderOperation(operationId: String) {
        stagedScheduledFolderOperations.remove(operationId)
        scheduledFolderJournalStore?.discard(operationId)
    }

    private suspend fun startCapturing(
        store: ScheduledFolderExportJournalStore,
        identity: ScheduledFolderOperationIdentity,
        mayCompareFreshCapture: Boolean,
    ): DurableScheduledFolderOperationStart {
        val header = identity.toJournal(phase = ScheduledFolderJournalPhase.CAPTURING)
        val save = store.saveWithDisposition(header)
        if (save == ScheduledFolderJournalSave.FAILED) return DurableScheduledFolderOperationStart.Failed
        stagedScheduledFolderOperations[identity.operationId] = StagedScheduledFolderOperation(
            identity = identity,
            dates = identity.ownerDates.map(LocalDate::parse),
            mayCompareCreatedCapture = mayCompareFreshCapture && save == ScheduledFolderJournalSave.CREATED,
        )
        return DurableScheduledFolderOperationStart.New
    }

    private suspend fun executeDurableJournal(
        store: ScheduledFolderExportJournalStore,
        initial: ScheduledFolderExportJournal,
        requestedDates: List<LocalDate>,
    ): ExportResult {
        coroutineContext.ensureActive()
        return withContext(NonCancellable) {
            executeDurableJournalNonCancellable(store, initial, requestedDates)
        }
    }

    private suspend fun executeDurableJournalNonCancellable(
        store: ScheduledFolderExportJournalStore,
        initial: ScheduledFolderExportJournal,
        requestedDates: List<LocalDate>,
    ): ExportResult {
        var journal = initial
        val successfulDates = linkedSetOf<LocalDate>()
        var commitFailed = false
        var verifiedArtifactCount = 0

        dayLoop@ for (dayIndex in journal.days.indices) {
            val date = LocalDate.parse(journal.days[dayIndex].ownerDate)
            for (artifactIndex in journal.days[dayIndex].artifacts.indices) {
                var artifact = journal.days[dayIndex].artifacts[artifactIndex]
                val expectedBytes = runCatching {
                    Base64.getDecoder().decode(artifact.contentBase64)
                }.getOrNull()
                if (expectedBytes == null) {
                    commitFailed = true
                    break@dayLoop
                }

                if (artifact.state == ScheduledFolderArtifactState.PREPARED) {
                    val observedDocumentId = when (val inspection =
                        fileExportManager.inspectDurableFile(
                            folderUriString = journal.folderUri,
                            relativePath = artifact.relativePath,
                        )
                    ) {
                        FileExportManager.DurableFileInspection.Missing -> null
                        is FileExportManager.DurableFileInspection.Found -> inspection.documentId
                        FileExportManager.DurableFileInspection.Ambiguous,
                        FileExportManager.DurableFileInspection.Unavailable -> {
                            commitFailed = true
                            break@dayLoop
                        }
                    }
                    artifact = artifact.copy(
                        state = ScheduledFolderArtifactState.BINDING,
                        documentId = observedDocumentId,
                    )
                    journal = journal.replacingArtifact(dayIndex, artifactIndex, artifact)
                    if (!store.save(journal)) {
                        commitFailed = true
                        break@dayLoop
                    }
                }

                if (artifact.state == ScheduledFolderArtifactState.BINDING) {
                    val existingFinalDocumentId = artifact.documentId
                    val bindsStaging = existingFinalDocumentId == null
                    val bound = fileExportManager.bindDurableFile(
                        folderUriString = journal.folderUri,
                        relativePath = if (bindsStaging) {
                            artifact.stagingRelativePath
                        } else {
                            artifact.relativePath
                        },
                        mediaType = artifact.mediaType,
                        expectedDocumentId = existingFinalDocumentId,
                        // A persisted staging intent owns its deterministic hidden name and may
                        // safely adopt the same document after a create-before-checkpoint crash.
                        requireMissing = false,
                    )
                    if (bound == null) {
                        commitFailed = true
                        break@dayLoop
                    }
                    artifact = artifact.copy(
                        state = if (bindsStaging) {
                            ScheduledFolderArtifactState.STAGING_BOUND
                        } else {
                            ScheduledFolderArtifactState.BOUND
                        },
                        documentId = bound.documentId,
                    )
                    journal = journal.replacingArtifact(dayIndex, artifactIndex, artifact)
                    if (!store.save(journal)) {
                        commitFailed = true
                        break@dayLoop
                    }
                }

                if (artifact.state == ScheduledFolderArtifactState.STAGING_BOUND) {
                    val stagingDocumentId = artifact.documentId
                    if (stagingDocumentId == null) {
                        commitFailed = true
                        break@dayLoop
                    }
                    var stagingInspection = fileExportManager.inspectDurableFile(
                        folderUriString = journal.folderUri,
                        relativePath = artifact.stagingRelativePath,
                    )
                    val stagingExact = stagingInspection is FileExportManager.DurableFileInspection.Found &&
                        stagingInspection.documentId == stagingDocumentId &&
                        stagingInspection.content.size == artifact.byteCount &&
                        sha256Hex(stagingInspection.content) == artifact.sha256
                    if (!stagingExact) {
                        val sameStagingDocument =
                            stagingInspection is FileExportManager.DurableFileInspection.Found &&
                                stagingInspection.documentId == stagingDocumentId
                        if (!sameStagingDocument || !fileExportManager.overwriteDurableBoundFile(
                                folderUriString = journal.folderUri,
                                relativePath = artifact.stagingRelativePath,
                                expectedDocumentId = stagingDocumentId,
                                content = expectedBytes,
                            )
                        ) {
                            commitFailed = true
                            break@dayLoop
                        }
                        stagingInspection = fileExportManager.inspectDurableFile(
                            folderUriString = journal.folderUri,
                            relativePath = artifact.stagingRelativePath,
                        )
                    }
                    val staged = stagingInspection is FileExportManager.DurableFileInspection.Found &&
                        stagingInspection.documentId == stagingDocumentId &&
                        stagingInspection.content.size == artifact.byteCount &&
                        sha256Hex(stagingInspection.content) == artifact.sha256
                    if (!staged) {
                        commitFailed = true
                        break@dayLoop
                    }
                    artifact = artifact.copy(state = ScheduledFolderArtifactState.STAGING_WRITTEN)
                    journal = journal.replacingArtifact(dayIndex, artifactIndex, artifact)
                    if (!store.save(journal)) {
                        commitFailed = true
                        break@dayLoop
                    }
                }

                if (artifact.state == ScheduledFolderArtifactState.STAGING_WRITTEN) {
                    val stagingDocumentId = artifact.documentId
                    if (stagingDocumentId == null) {
                        commitFailed = true
                        break@dayLoop
                    }
                    val finalInspection = fileExportManager.inspectDurableFile(
                        folderUriString = journal.folderUri,
                        relativePath = artifact.relativePath,
                    )
                    val finalDocumentId = when {
                        finalInspection is FileExportManager.DurableFileInspection.Found &&
                            finalInspection.documentId == stagingDocumentId &&
                            finalInspection.content.size == artifact.byteCount &&
                            sha256Hex(finalInspection.content) == artifact.sha256 -> stagingDocumentId
                        finalInspection == FileExportManager.DurableFileInspection.Missing -> {
                            val staged = fileExportManager.inspectDurableFile(
                                folderUriString = journal.folderUri,
                                relativePath = artifact.stagingRelativePath,
                            )
                            val stagingStillExact =
                                staged is FileExportManager.DurableFileInspection.Found &&
                                    staged.documentId == stagingDocumentId &&
                                    staged.content.size == artifact.byteCount &&
                                    sha256Hex(staged.content) == artifact.sha256
                            if (!stagingStillExact) {
                                commitFailed = true
                                break@dayLoop
                            }
                            val renamed = fileExportManager.renameDurableBoundFile(
                                folderUriString = journal.folderUri,
                                stagingRelativePath = artifact.stagingRelativePath,
                                finalRelativePath = artifact.relativePath,
                                expectedDocumentId = stagingDocumentId,
                            )
                            if (renamed == null) {
                                commitFailed = true
                                break@dayLoop
                            }
                            renamed.documentId
                        }
                        else -> {
                            commitFailed = true
                            break@dayLoop
                        }
                    }
                    artifact = artifact.copy(
                        state = ScheduledFolderArtifactState.BOUND,
                        documentId = finalDocumentId,
                    )
                    journal = journal.replacingArtifact(dayIndex, artifactIndex, artifact)
                    if (!store.save(journal)) {
                        commitFailed = true
                        break@dayLoop
                    }
                }

                val expectedDocumentId = artifact.documentId
                if (expectedDocumentId == null) {
                    commitFailed = true
                    break@dayLoop
                }
                var inspection = fileExportManager.inspectDurableFile(
                    folderUriString = journal.folderUri,
                    relativePath = artifact.relativePath,
                )
                if (artifact.state == ScheduledFolderArtifactState.BOUND) {
                    val alreadyExact = inspection is FileExportManager.DurableFileInspection.Found &&
                        inspection.documentId == expectedDocumentId &&
                        inspection.content.size == artifact.byteCount &&
                        sha256Hex(inspection.content) == artifact.sha256
                    if (!alreadyExact) {
                        val sameBoundDocument = inspection is FileExportManager.DurableFileInspection.Found &&
                            inspection.documentId == expectedDocumentId
                        if (!sameBoundDocument || !fileExportManager.overwriteDurableBoundFile(
                                folderUriString = journal.folderUri,
                                relativePath = artifact.relativePath,
                                expectedDocumentId = expectedDocumentId,
                                content = expectedBytes,
                            )
                        ) {
                            commitFailed = true
                            break@dayLoop
                        }
                        inspection = fileExportManager.inspectDurableFile(
                            folderUriString = journal.folderUri,
                            relativePath = artifact.relativePath,
                        )
                    }
                    val committed = inspection is FileExportManager.DurableFileInspection.Found &&
                        inspection.documentId == expectedDocumentId &&
                        inspection.content.size == artifact.byteCount &&
                        sha256Hex(inspection.content) == artifact.sha256
                    if (!committed) {
                        commitFailed = true
                        break@dayLoop
                    }
                    artifact = artifact.copy(state = ScheduledFolderArtifactState.ACKNOWLEDGED)
                    journal = journal.replacingArtifact(dayIndex, artifactIndex, artifact)
                    if (!store.save(journal)) {
                        commitFailed = true
                        break@dayLoop
                    }
                } else {
                    val stillExact = inspection is FileExportManager.DurableFileInspection.Found &&
                        inspection.documentId == expectedDocumentId &&
                        inspection.content.size == artifact.byteCount &&
                        sha256Hex(inspection.content) == artifact.sha256
                    if (!stillExact) {
                        commitFailed = true
                        break@dayLoop
                    }
                }
                if (date in requestedDates) verifiedArtifactCount++
            }
            successfulDates += date
        }

        val requestedDateSet = requestedDates.toSet()
        val captureFailures = journal.captureFailures.associate { failure ->
            val date = LocalDate.parse(failure.ownerDate)
            date to FailedDateDetail(
                date = date,
                reason = ExportFailureReason.valueOf(failure.reason),
            )
        }
        val unresolvedPlannedDates = journal.days
            .map { LocalDate.parse(it.ownerDate) }
            .filterNot { it in successfulDates }
        val requestedSuccessfulDates = successfulDates.filter { it in requestedDateSet }
        val requestedUnresolvedDates = unresolvedPlannedDates.filter { it in requestedDateSet }
        val requestedCaptureFailures = captureFailures.filterKeys { it in requestedDateSet }
        val failedDetails = buildList {
            addAll(requestedCaptureFailures.values)
            addAll(requestedUnresolvedDates.map { date ->
                FailedDateDetail(date, ExportFailureReason.FILE_WRITE_ERROR)
            })
        }.sortedBy { it.date }
        val retryIds = if (commitFailed) {
            requestedUnresolvedDates.associateWith { journal.operationId }
        } else {
            emptyMap()
        }
        return ExportResult(
            successCount = requestedSuccessfulDates.size,
            totalCount = requestedDates.size,
            failedDateDetails = failedDetails,
            target = ExportTarget.DEVICE_FOLDER,
            artifactCount = verifiedArtifactCount,
            retryFolderOperationIds = retryIds,
            freshCaptureRetryDates = requestedCaptureFailures.keys,
            usesDurableFolderJournal = true,
        )
    }

    private suspend fun durableIdentity(
        operationId: String,
        dates: List<LocalDate>,
        settings: ExportSettings,
        settingsSnapshotJson: String,
    ): ScheduledFolderOperationIdentity? {
        val normalizedDates = dates.distinct().sorted()
        if (dates != normalizedDates || normalizedDates.isEmpty() ||
            !operationId.matches(Regex("[A-Za-z0-9._-]{1,128}")) ||
            settingsSnapshotJson.isBlank() ||
            !AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings)
        ) return null
        val pin = settings.executionEnginePin ?: return null
        if (pin.engine == ExportEngineMode.legacy || !ExportEnginePinCodec.isStructurallyValid(pin)) {
            return null
        }
        val snapshot = AndroidExportSettingsSnapshotCodec.decodeOrNull(settingsSnapshotJson)
            ?: return null
        if (snapshot.enginePin != pin ||
            snapshot.exportTarget != ExportTarget.DEVICE_FOLDER ||
            snapshot.scheduledExportTarget != ExportTarget.DEVICE_FOLDER
        ) return null
        val recapturedSnapshot = runCatching {
            AndroidExportSettingsSnapshot.capture(
                settings = settings,
                pin = pin,
                zone = ZoneId.of(snapshot.ianaTimeZone),
            )
        }.getOrNull() ?: return null
        if (AndroidExportSettingsSnapshotCodec.encodeCanonical(recapturedSnapshot) != settingsSnapshotJson) {
            return null
        }
        val folderUri = settingsRepository.getExportFolderUri()?.takeIf { it.isNotBlank() }
            ?: return null
        return ScheduledFolderOperationIdentity(
            operationId = operationId,
            folderUri = folderUri,
            settingsSnapshotSha256 = sha256Hex(settingsSnapshotJson.toByteArray(StandardCharsets.UTF_8)),
            enginePinJson = ExportEnginePinCodec.encodeCanonical(pin),
            ownerDates = normalizedDates.map(LocalDate::toString),
        )
    }

    private fun durableFailure(
        dates: List<LocalDate>,
        operationId: String? = null,
        wasCancelled: Boolean = false,
        freshCaptureRetryDates: Set<LocalDate> = emptySet(),
    ): ExportResult = ExportResult(
        successCount = 0,
        totalCount = dates.size,
        failedDateDetails = dates.distinct().sorted().map { date ->
            FailedDateDetail(date, ExportFailureReason.FILE_WRITE_ERROR)
        },
        wasCancelled = wasCancelled,
        target = ExportTarget.DEVICE_FOLDER,
        retryFolderOperationIds = operationId?.let { id ->
            dates.associateWith { id }
        }.orEmpty(),
        freshCaptureRetryDates = freshCaptureRetryDates,
        usesDurableFolderJournal = true,
        remainingDates = dates.toSet().takeIf { wasCancelled }.orEmpty(),
    )

    override suspend fun previewHealthData(data: HealthData, settings: ExportSettings): ExportPreviewDay {
        if (settings.hasWakeDateNote()) return previewWakeDateNote(data, settings)
        val (frozenData, frozenSettings) = try { freezeNightNoteInput(data, settings) }
        catch (error: Throwable) { rethrowCancellationOrFatal(error); return planningFailurePreview(data) }
        return previewCapturedHealthData(frozenData, frozenSettings)
    }

    override fun supportsWakeDateFolderPreviewRange(aggregate: Boolean): Boolean =
        wakeDatePreviewCandidate()?.supportsWakeDateRange(aggregate) == true

    private fun wakeDatePreviewCandidate(): FolderPreviewPlanCandidate? =
        folderPreviewPlanCandidate ?: syntheticV6PreviewCandidate()

    override suspend fun planWakeDateFolderPreviewDay(data: HealthData, settings: ExportSettings): ExportArtifactPlan? =
        wakeDatePreviewCandidate()?.select(data, settings, wakeDateOnly = true)?.plan

    override suspend fun composeWakeDateFolderPreviewRange(
        captures: List<Pair<HealthData, ExportArtifactPlan>>, settings: ExportSettings,
    ): List<ExportPreviewDay>? {
        val formats = orderedWakeDateSummaryFormats(settings.selectedExportFormats)
        if (formats.isEmpty() || settings.dailyNoteInjection.enabled || settings.individualTracking.globalEnabled) return null
        val selected = captures.map { (data, plan) ->
            if (plan.profile != AndroidExportProfile.android_sleep_v6 || plan.items.size != formats.size) return null
            if (plan.items.zip(formats).any { (item, format) ->
                    item.relativePath != settings.aggregateRelativePath(data.date, format) ||
                        item.mediaType != format.artifactMediaType() || item.writeMode != ExportArtifactWriteMode.overwrite
                }
            ) return null
            data to FolderPreviewPlanCandidate.Selection(plan, formats)
        }
        return composeCapturedFolderPreviewRange(selected, settings)
    }

    override fun supportsCapturedV5FolderPreviewRange(): Boolean =
        capturedV5PreviewCandidate()?.supportsCapturedV5Range() == true

    private fun capturedV5PreviewCandidate(): FolderPreviewPlanCandidate? =
        folderPreviewPlanCandidate ?: syntheticV5PreviewCandidate()

    override suspend fun selectCapturedV5FolderPreviewRange(
        captures: List<HealthData>, saved: ExportSettings, settings: ExportSettings,
    ): List<ExportPreviewDay>? {
        val candidate = capturedV5PreviewCandidate() ?: return null
        val plans = try {
            captures.map { data ->
                QualifiedForegroundV5BoundShadow.withPreviewOwner(data, saved, previewCandidate = true) {
                    QualifiedForegroundSparseV5Shadow.withPreviewOwner(data, saved, previewCandidate = true) {
                        candidate.selectCapturedV5(data, settings)
                    }
                } ?: return null
            }
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            // Discard partial candidate plans before native fallback. Caller cancellation still stops the range.
            coroutineContext.ensureActive()
            return null
        }
        return composeCapturedFolderPreviewRange(captures.zip(plans), settings)
    }

    private suspend fun composeCapturedFolderPreviewRange(
        captures: List<Pair<HealthData, FolderPreviewPlanCandidate.Selection>>, settings: ExportSettings,
    ): List<ExportPreviewDay>? {
        val folderUri = try {
            val paths = captures.flatMap { (_, selection) -> selection.plan.items.map { it.relativePath } }
            paths.forEach(::validateRelativePath)
            if (paths.map(::portableArtifactPathKey).distinct().size != paths.size) return null
            captures.forEach { (_, selection) ->
                selection.plan.items.forEach { it.content.decodeToString(throwOnInvalidSequence = true) }
            }
            // The candidate may refuse any day. Read the destination only after the entire range is planned.
            coroutineContext.ensureActive()
            settingsRepository.getExportFolderUri()
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return null
        }
        return captures.map { (data, selection) ->
            coroutineContext.ensureActive()
            previewPlan(data, selection.plan, selection.formats, settings, folderUri)
        }
    }

    override fun supportsAnalyticalV7FolderPreview(): Boolean =
        analyticalV7PreviewCandidate()?.supportsAnalyticalV7Preview() == true

    private fun analyticalV7PreviewCandidate(): FolderPreviewPlanCandidate? =
        folderPreviewPlanCandidate ?: syntheticV7PreviewCandidate()

    private suspend fun previewCapturedHealthData(data: HealthData, settings: ExportSettings): ExportPreviewDay {
        // Match iOS preview behavior: a destination is required to write an export, but not
        // to inspect the files Health.md would generate. Without a folder, write-mode previews
        // use a new-file baseline because there is no existing destination file to merge.
        val folderUri = settingsRepository.getExportFolderUri()

        if (settings.selectedExportFormats.isEmpty()) {
            return ExportPreviewDay(
                date = data.date,
                issues = listOf(ExportPreviewIssue(ExportPreviewIssueKind.NO_FORMATS_SELECTED)),
            )
        }

        var destinationReads = emptyMap<String, PreviewBaseline>()
        analyticalV7PreviewCandidate()?.selectAnalyticalV7(data, settings) { paths ->
            destinationReads = paths.associateWith { readPreviewBaseline(folderUri, it, settings.writeMode) }
            destinationReads.takeIf { reads -> reads.values.all { it.confirmed } }
                ?.mapValues { (_, read) -> read.content }
        }?.let { return it }
        val candidate = folderPreviewPlanCandidate ?: syntheticV6PreviewCandidate()
        candidate?.select(data, settings, wakeDateOnly = folderPreviewPlanCandidate == null)?.let { selection ->
            val preview = previewPlan(data, selection.plan, selection.formats, settings, folderUri)
            if (preview.failureReason == null) return preview
        }
        val selection = try {
            dailyAggregatePlanner.plan(data, settings)
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
            return planningFailurePreview(data)
        }
        return when (selection) {
            LocalDailyAggregatePlanningResult.Legacy -> previewLegacy(folderUri, data, settings, destinationReads)
            is LocalDailyAggregatePlanningResult.Failed -> planningFailurePreview(data)
            is LocalDailyAggregatePlanningResult.Planned ->
                previewPlan(data, selection.plan, selection.formats, settings, folderUri)
        }
    }

    private fun freezeNightNoteInput(data: HealthData, settings: ExportSettings): Pair<HealthData,ExportSettings> {
        if (!settings.dailyNoteInjection.enabled ||
            settings.executionSleepCaptureContext?.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS) return data to settings
        validateRelativePath(settings.dailyNoteInjection.resolvedPath(data.date))
        return data.immutableWakeDateSource() to settings.copy(
            exportFormats=Collections.unmodifiableSet(settings.exportFormats.toSet()),
            formatCustomization=settings.formatCustomization.frozenCopy(),
            metricSelection=settings.metricSelection.copy(enabledMetrics=Collections.unmodifiableSet(settings.metricSelection.enabledMetrics.toSet())),
            executionSleepCaptureContext=settings.executionSleepCaptureContext.copy(),
            dailyNoteInjection=settings.dailyNoteInjection.copy(enabledMetrics=Collections.unmodifiableSet(settings.dailyNoteInjection.enabledMetrics.toSet())),
            individualTracking=settings.individualTracking.copy(
                enabledMetrics=Collections.unmodifiableSet(settings.individualTracking.enabledMetrics.toSet()),
                metricConfigs=Collections.unmodifiableMap(settings.individualTracking.metricConfigs.toMap())))
    }

    private fun ExportSettings.hasWakeDateNote(): Boolean = dailyNoteInjection.enabled &&
        executionSleepCaptureContext?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS

    /** Capture before any destination lookup or renderer suspension. */
    private fun freezeWakeDateNote(data: HealthData, settings: ExportSettings): Pair<HealthData, ExportSettings> {
        require(ExportEnginePinPlanner.supportsWakeDateDailyNote(settings) &&
            (!settings.executionEngineAuthorityIsFrozen || settings.executionEnginePin != null))
        val request = FrozenDailyAggregateExportRequest.capture(data, settings,
            AndroidExportProfile.android_sleep_v6, ExportEngineMode.rust,
            DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString()))
        return request.data to settings.copy(
            exportFormats = Collections.unmodifiableSet(settings.exportFormats.toSet()),
            formatCustomization = request.customization, metricSelection = request.metricSelection,
            executionSleepCaptureContext = request.captureContext,
            dailyNoteInjection = settings.dailyNoteInjection.copy(
                enabledMetrics = Collections.unmodifiableSet(settings.dailyNoteInjection.enabledMetrics.toSet())))
    }

    private data class WakeDateNoteOutput(
        val aggregate: LocalDailyAggregatePlanningResult.Planned,
        val note: PreparedWakeDateDailyNote,
        val original: FileExportManager.DurableFileInspection,
        val result: InjectionResult,
        val content: String?,
    )

    private suspend fun materializeWakeDateNote(
        data: HealthData, settings: ExportSettings, folderUri: String?,
    ): WakeDateNoteOutput {
        val note = PreparedWakeDateDailyNote.prepare(data, settings,
            DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString()))
        val aggregate = dailyAggregatePlanner.plan(data, settings.copy(
            dailyNoteInjection = settings.dailyNoteInjection.copy(enabled = false),
            executionEnginePin = note.pin, executionEngineAuthorityIsFrozen = true))
        require(aggregate is LocalDailyAggregatePlanningResult.Planned &&
            aggregate.mode == ExportEngineMode.rust && aggregate.plan.profile == note.pin.profile)
        val noteKey = portableArtifactPathKey(note.relativePath)
        require(aggregate.plan.items.none { portableArtifactPathKey(it.relativePath) == noteKey }) {
            "daily note path conflicts with aggregate output"
        }
        val original = folderUri?.let { fileExportManager.inspectDurableFile(it, note.relativePath) }
            ?: FileExportManager.DurableFileInspection.Missing
        val existing = when (original) {
            FileExportManager.DurableFileInspection.Missing -> null
            is FileExportManager.DurableFileInspection.Found -> original.content.decodeToString(throwOnInvalidSequence = true)
            else -> error("daily note destination is unavailable")
        }
        val (result, content) = dailyNoteInjector.injectPrepared(existing, note)
        require(result != InjectionResult.FAILED)
        return WakeDateNoteOutput(aggregate, note, original, result, content)
    }

    private suspend fun exportWakeDateNote(data: HealthData, settings: ExportSettings): Boolean = try {
        val (frozenData, frozenSettings) = freezeWakeDateNote(data, settings)
        val folderUri = settingsRepository.getExportFolderUri()
        if (folderUri == null) false else {
            val output = materializeWakeDateNote(frozenData, frozenSettings, folderUri)
            if (settingsRepository.getExportFolderUri() != folderUri) false
            else if (!commitPlanAndIndividualEntries(folderUri, frozenData, frozenSettings, output.aggregate.plan, output.note.relativePath)) false
            else if (output.result == InjectionResult.SKIPPED) true
            else if (settingsRepository.getExportFolderUri() != folderUri) false
            else {
                val committed = commitScopedNote(folderUri, output.note.relativePath, output.original, output.content)
                if (committed && output.result == InjectionResult.UPDATED &&
                    output.original is FileExportManager.DurableFileInspection.Found && output.content != null &&
                    settings.exportTarget == ExportTarget.DEVICE_FOLDER && settings.writeMode == SettingsWriteMode.OVERWRITE &&
                    settings.executionEnginePin == null && !settings.executionEngineAuthorityIsFrozen
                ) {
                    QualifiedWakeDateV6NoteShadow.comparePublished(folderUri, output.note, output.original.content, output.content)
                }
                committed
            }
        }
    } catch (error: Throwable) {
        rethrowCancellationOrFatal(error)
        false
    }

    private fun commitScopedNote(folderUri: String, relativePath: String,
        original: FileExportManager.DurableFileInspection, content: String?): Boolean {
        val latest = fileExportManager.inspectDurableFile(folderUri, relativePath)
        val expectedId = when (original) {
            FileExportManager.DurableFileInspection.Missing -> {
                if (latest != FileExportManager.DurableFileInspection.Missing) return false
                null
            }
            is FileExportManager.DurableFileInspection.Found -> {
                if (latest !is FileExportManager.DurableFileInspection.Found ||
                    latest.documentId != original.documentId || !latest.content.contentEquals(original.content)) return false
                original.documentId
            }
            else -> return false
        }
        if (content == null) return false
        val bound = fileExportManager.bindDurableFile(folderUri, relativePath, "text/markdown",
            expectedDocumentId = expectedId, requireMissing = expectedId == null) ?: return false
        return fileExportManager.overwriteDurableBoundFile(folderUri, relativePath,
            bound.documentId, content.encodeToByteArray())
    }

    private suspend fun previewWakeDateNote(data: HealthData, settings: ExportSettings): ExportPreviewDay = try {
        val (frozenData, frozenSettings) = freezeWakeDateNote(data, settings)
        val folderUri = settingsRepository.getExportFolderUri()
        val output = materializeWakeDateNote(frozenData, frozenSettings, folderUri)
        val preview = previewPlan(frozenData, output.aggregate.plan, output.aggregate.formats, frozenSettings, folderUri)
        preview.copy(sideEffects = preview.sideEffects + listOf(ExportPreviewSideEffect(
            type = ExportPreviewSideEffectType.DAILY_NOTE, relativePath = output.note.relativePath,
            action = when (output.result) {
                InjectionResult.CREATED -> ExportPreviewSideEffectAction.CREATE_DAILY_NOTE
                InjectionResult.UPDATED -> ExportPreviewSideEffectAction.UPDATE_DAILY_NOTE
                InjectionResult.SKIPPED -> ExportPreviewSideEffectAction.SKIP_DAILY_NOTE
                InjectionResult.FAILED -> ExportPreviewSideEffectAction.DAILY_NOTE_FAILED
            },
            byteCount = output.content?.encodeToByteArray()?.size ?: 0,
            content = output.content, wouldWrite = output.content != null)))
    } catch (error: Throwable) {
        rethrowCancellationOrFatal(error)
        planningFailurePreview(data)
    }

    private suspend fun exportLegacy(
        folderUri: String,
        data: HealthData,
        settings: ExportSettings,
    ): Boolean {
        val writeMode = settings.writeMode.toFileWriteMode()
        val aggregateFiles = buildAggregateFiles(data, settings)
        if (aggregateFiles.isEmpty()) return false
        observeLegacyGeneratedUpdatePayloads(data, settings, aggregateFiles)
        val noteShadow = foregroundScopedNightNoteShadow?.takeIf {
            QualifiedForegroundTypeScriptShadow.admitsScopedNightNote(data, settings)
        }
        var scopedPatch: Pair<ScopedNightPatchInput, String>? = null
        val onMerged: ((ScopedNightPatchInput, String) -> Unit)? = if (noteShadow == null) null else { input, patch ->
            scopedPatch = input to patch
        }
        val sideEffects = buildSideEffects(folderUri, data, settings, onMerged)
        if (sideEffects.any { it.action == ExportPreviewSideEffectAction.DAILY_NOTE_FAILED }) return false
        if (sideEffects.any { it.scopedNoteBaseline != null }) {
            val paths = aggregateFiles.map { it.relativePath } + sideEffects.filter { it.wouldWrite }.map { it.relativePath }
            try { paths.forEach(::validateRelativePath) } catch (_: IllegalArgumentException) { return false }
            if (paths.map(::portableArtifactPathKey).distinct().size != paths.size ||
                settingsRepository.getExportFolderUri() != folderUri) return false
        }

        scopedPatch?.let { (input, patch) -> noteShadow?.compare(input, patch) }
        observeLegacyForegroundJson(data, settings, aggregateFiles)

        val compareV7 = analyticalV7FolderObserver != null && sideEffects.isEmpty() &&
            QualifiedAnalyticalV7FolderShadow.ownsWrite(data, settings)
        val compareV5 = v5DestinationObserver != null && sideEffects.isEmpty() &&
            QualifiedForegroundV5BoundShadow.ownsDestination(data, settings, preview = false)
        var published = if ((compareV7 || compareV5) && writeMode != FileExportManager.WriteMode.OVERWRITE)
            linkedMapOf<ExportFormat, FileExportManager.PublishedFile>() else null
        for (planned in aggregateFiles) {
            val captured = published
            if (captured == null) {
                if (!fileExportManager.writeFile(folderUri, planned.subfolder, planned.fileName, planned.extension,
                        planned.content, writeMode)) return false
            } else {
                val result = fileExportManager.writeFileCapturingPublication(folderUri, planned.subfolder,
                    planned.fileName, planned.extension, planned.content, writeMode)
                if (!result.succeeded) return false
                val file = result.publication
                if (file == null || (file.baseline?.length ?: 0) > QualifiedAnalyticalV7FolderShadow.MAXIMUM_FOLDER_FILE_BYTES ||
                    file.content.length > QualifiedAnalyticalV7FolderShadow.MAXIMUM_FOLDER_FILE_BYTES
                ) published = null
                else captured[planned.format] = file
            }
        }
        try {
            if (compareV7 && writeMode == FileExportManager.WriteMode.OVERWRITE) {
                val files = aggregateFiles.map { file ->
                    ExportPreviewFile(file.format, file.relativePath, file.content.encodeToByteArray().size, file.content)
                }
                observeAnalyticalV7Folder(AnalyticalV7FolderOperation.WRITE, data, settings, files)
            }
            published?.let { records ->
                if (compareV7) {
                    val files = aggregateFiles.map { planned ->
                        val content = records.getValue(planned.format).content
                        ExportPreviewFile(planned.format, planned.relativePath, content.encodeToByteArray().size, content)
                    }
                    observeAnalyticalV7Folder(AnalyticalV7FolderOperation.WRITE, data, settings, files, records.mapValues { it.value.baseline })
                }
                if (compareV5) observeV5Destination(data, settings, V5DestinationObservation.WRITE, aggregateFiles, records)
            }
        } catch (_: CancellationException) {
            // All files were published. Cancellation of the diagnostic cannot undo the native result.
        }
        val sideEffectSuccess = sideEffects.all { planned ->
            if (planned.scopedNoteBaseline != null) {
                settingsRepository.getExportFolderUri() == folderUri &&
                    commitScopedNote(folderUri, planned.relativePath, planned.scopedNoteBaseline, planned.content)
            } else if (!planned.wouldWrite) {
                true
            } else {
                fileExportManager.writeFileAtRelativePath(
                    folderUriString = folderUri,
                    relativePath = planned.relativePath,
                    content = planned.content.orEmpty(),
                    writeMode = writeMode,
                )
            }
        }

        if (sideEffectSuccess) {
            try {
                observeLegacyV5Overwrite(data, settings, aggregateFiles)
            } catch (_: CancellationException) {
                // A publication diagnostic cannot undo the native writes.
            }
        }
        return sideEffectSuccess
    }

    private suspend fun observeAnalyticalV7Folder(
        operation: AnalyticalV7FolderOperation,
        data: HealthData,
        settings: ExportSettings,
        files: List<ExportPreviewFile>,
        baseline: Map<ExportFormat, String?>? = null,
    ) {
        try {
            analyticalV7FolderObserver?.observe(operation, data, settings, files, baseline)
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
        }
    }

    private suspend fun observeV5Destination(
        data: HealthData,
        settings: ExportSettings,
        observation: V5DestinationObservation,
        payloads: List<PlannedAggregateFile>,
        results: Map<ExportFormat, FileExportManager.PublishedFile>,
    ) {
        val observer = v5DestinationObserver ?: return
        val formats = settings.selectedExportFormats.sortedBy { it.ordinal }
        if (payloads.map { it.format } != formats || results.keys != formats.toSet() ||
            payloads.any { it.relativePath != settings.aggregateRelativePath(data.date, it.format) } ||
            !QualifiedForegroundV5BoundShadow.claimDestination(data, settings, observation != V5DestinationObservation.WRITE)) return
        try {
            val request = FrozenDailyAggregateExportRequest.capture(
                data, settings, AndroidExportProfile.android_analytical_v5, ExportEngineMode.shadow,
                DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString()),
            )
            observer.observe(request, settings.writeMode, payloads.map {
                val result = results.getValue(it.format)
                V5DestinationFile(it.format, it.content, result.baseline, result.content)
            }, observation)
        } catch (error: Throwable) {
            rethrowCancellationOrFatal(error)
        }
    }

    /** Observe only already-generated payloads, before side-effect inspection or destination reads. */
    private suspend fun observeLegacyGeneratedUpdatePayloads(
        data: HealthData,
        settings: ExportSettings,
        files: List<PlannedAggregateFile>,
    ) {
        val observer = legacyForegroundUpdatePayloadShadowObserver ?: return
        if (settings.writeMode != SettingsWriteMode.UPDATE ||
            !coroutineContext.allowsInteractiveRouteConsent()) return
        coroutineContext.ensureActive()
        try {
            QualifiedForegroundTypeScriptShadow.withGeneratedUpdatePayloads(data, settings) compare@{
                val formats = listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV)
                if (files.map { it.format } != formats || files.any { it.content.length > 8192 }) return@compare
                val expectedPaths = listOf("health/${data.date}.md", "health/${data.date}-bases.md",
                    "health/${data.date}.json", "health/${data.date}.csv")
                if (files.map { it.relativePath } != expectedPaths) return@compare
                val contents = files.map { it.content.encodeToByteArray() }
                if (contents.any { it.size > 8192 } || contents.sumOf { it.size } > 32768) return@compare
                val request = FrozenDailyAggregateExportRequest.capture(data, settings,
                    AndroidExportProfile.android_frozen_v4, ExportEngineMode.shadow,
                    legacyForegroundUpdatePayloadShadowIds.next())
                val media = listOf("text/markdown; charset=utf-8", "text/markdown; charset=utf-8",
                    "application/json", "text/csv; charset=utf-8")
                val items = files.mapIndexed { index, file ->
                    val content = contents[index]
                    val digest = shadowArtifactSha256Hex(content)
                    ExportArtifactPlanItem(
                        artifactId = artifactIdHex(request.ids.requestId, request.ids.sessionId, request.profile,
                            file.relativePath, media[index], ExportArtifactWriteMode.overwrite, digest),
                        relativePath = file.relativePath, mediaType = media[index],
                        writeMode = ExportArtifactWriteMode.overwrite, content = content, sha256 = digest,
                    )
                }
                val generated = ExportArtifactPlan(ExportArtifactPlan.SCHEMA, ExportArtifactPlan.VERSION,
                    request.ids.requestId, request.ids.sessionId, request.profile, items)
                observer.observe(request, generated)
            }
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            coroutineContext.ensureActive()
        }
        coroutineContext.ensureActive()
    }

    /** Observe the already-rendered native JSON once. No capture, exporter or writer capability. */
    private suspend fun observeLegacyForegroundJson(
        data: HealthData,
        settings: ExportSettings,
        files: List<PlannedAggregateFile>,
    ) {
        val observer = if (settings.writeMode == SettingsWriteMode.APPEND) {
            legacyForegroundAppendShadowObserver
        } else {
            legacyForegroundShadowObserver
        } ?: return
        // The app installs this context only for manual exports from its export screen.
        if (!coroutineContext.allowsInteractiveRouteConsent()) return
        coroutineContext.ensureActive()
        try {
            val context = settings.executionSleepCaptureContext ?: return
            val detail = settings.exportDetailSelection()
            val append = settings.writeMode == SettingsWriteMode.APPEND
            if (append && !QualifiedForegroundTypeScriptShadow.admitsAppendOwner(data, settings)) return
            if (settings.exportMode != ExportMode.COMPATIBILITY ||
                settings.exportTarget != ExportTarget.DEVICE_FOLDER ||
                (settings.writeMode != SettingsWriteMode.OVERWRITE && !append) ||
                settings.formatCustomization.compatibilitySchemaProfile != CompatibilitySchemaProfile.IOS_V4_FROZEN ||
                !settings.executionSleepCaptureAuthorityIsFrozen ||
                context.sleepDayAttribution != SleepDayAttribution.NIGHT_BEGINS ||
                (context.exportProfileID != AndroidExportProfile.android_frozen_v4.publicProfileId && !(append && context.exportProfileID == null)) ||
                context.zoneId.id != "UTC" || settings.executionEnginePin != null || settings.executionEngineAuthorityIsFrozen ||
                settings.includeGranularData || detail.any || detail.sleepSessionList || detail.analyticalExpansion ||
                settings.dailyNoteInjection.enabled || settings.individualTracking.globalEnabled ||
                settings.selectedExportFormats != setOf(ExportFormat.JSON) || files.size != 1 ||
                files.single().format != ExportFormat.JSON) return
            val request = FrozenDailyAggregateExportRequest.capture(data, settings, AndroidExportProfile.android_frozen_v4,
                ExportEngineMode.shadow, legacyForegroundShadowIds.next())
            val file = files.single()
            if (file.relativePath != request.relativePath(ExportFormat.JSON)) return
            val content = file.content.encodeToByteArray()
            if (append && content.size > 8192) return
            val digest = shadowArtifactSha256Hex(content)
            val diagnosticMode = if (append) ExportArtifactWriteMode.append else ExportArtifactWriteMode.overwrite
            val mediaType = "application/json"
            val item = ExportArtifactPlanItem(
                artifactId = artifactIdHex(request.ids.requestId, request.ids.sessionId, request.profile,
                    file.relativePath, mediaType, diagnosticMode, digest),
                relativePath = file.relativePath, mediaType = mediaType,
                writeMode = diagnosticMode, content = content, sha256 = digest,
            )
            val native = ExportArtifactPlan(schema = ExportArtifactPlan.SCHEMA, artifactPlanVersion = ExportArtifactPlan.VERSION,
                requestId = request.ids.requestId, sessionId = request.ids.sessionId, profile = request.profile,
                items = listOf(item))
            observer.observe(request, native)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
            // Observer/preparation faults are diagnostic while the actual parent remains active.
            // Neither exception text nor input/output content is logged or selected for writing.
            coroutineContext.ensureActive()
        }
        coroutineContext.ensureActive()
    }

    private suspend fun observeLegacyV5Overwrite(
        data: HealthData, settings: ExportSettings, payloads: List<PlannedAggregateFile>,
    ) {
        val observer = foregroundCapturedV5ShadowObserver ?: return
        if (settings.executionEnginePin != null || settings.executionEngineAuthorityIsFrozen ||
            settings.dailyRecordSchemaProfile() != DailyRecordSchemaProfile.ANDROID_ANALYTICAL_V5 ||
            !AndroidDailyAggregateExportPlanner.supportsNonLegacy(settings)) return
        try {
            val request = FrozenDailyAggregateExportRequest.capture(
                data, settings, AndroidExportProfile.android_analytical_v5, ExportEngineMode.shadow,
                DailyAggregateExportIds(UUID.randomUUID().toString(), UUID.randomUUID().toString()),
            )
            if (!QualifiedForegroundSparseV5Shadow.ownsOverwrite(request) &&
                !QualifiedForegroundV5BoundShadow.owns(request)) return
            if (payloads.map { it.format } != request.formats ||
                payloads.any { it.relativePath != request.relativePath(it.format) }) return
            val native = dailyAggregatePlanFromContents(request, payloads.map {
                it.content.encodeToByteArray(throwOnInvalidSequence = true)
            })
            coroutineContext.ensureActive()
            observer.observe(request, native)
        } catch (error: Throwable) {
            if (error.isFatalExportEngineFailure()) throw error
        }
        coroutineContext.ensureActive()
    }

    private suspend fun previewLegacy(
        folderUri: String?,
        data: HealthData,
        settings: ExportSettings,
        destinationReads: Map<String, PreviewBaseline>,
    ): ExportPreviewDay {
        val compareV7 = analyticalV7FolderObserver != null && QualifiedAnalyticalV7FolderShadow.ownsDestinationPreview(data, settings)
        val compareV5 = v5DestinationObserver != null && QualifiedForegroundV5BoundShadow.ownsDestination(data, settings, preview = true)
        val baseline = if (compareV7 || compareV5) mutableMapOf<ExportFormat, String?>() else null
        val payloads = buildAggregateFiles(data, settings)
        observeLegacyV5Overwrite(data, settings, payloads)
        val files = payloads.map { planned ->
            val previewContent = contentAfterWriteMode(
                folderUri = folderUri,
                relativePath = planned.relativePath,
                extension = planned.extension,
                newContent = planned.content,
                settings = settings,
                onBaseline = baseline?.let { captured -> { existing -> captured[planned.format] = existing } },
                previewBaseline = destinationReads[planned.relativePath],
            )
            ExportPreviewFile(
                format = planned.format,
                relativePath = planned.relativePath,
                byteCount = previewContent.toByteArray(Charsets.UTF_8).size,
                content = previewContent,
            )
        }

        val plannedSideEffects = buildSideEffects(folderUri, data, settings)
        if (plannedSideEffects.any { it.action == ExportPreviewSideEffectAction.DAILY_NOTE_FAILED }) {
            return planningFailurePreview(data)
        }
        if (plannedSideEffects.any { it.scopedNoteBaseline != null }) {
            val paths = files.map { it.relativePath } + plannedSideEffects.filter { it.wouldWrite }.map { it.relativePath }
            try { paths.forEach(::validateRelativePath) } catch (_: IllegalArgumentException) { return planningFailurePreview(data) }
            if (paths.map(::portableArtifactPathKey).distinct().size != paths.size) return planningFailurePreview(data)
        }
        val sideEffects = plannedSideEffects.map { planned ->
            val previewContent = planned.content?.let { content ->
                if (planned.wouldWrite && planned.scopedNoteBaseline == null) {
                    contentAfterWriteMode(
                        folderUri = folderUri,
                        relativePath = planned.relativePath,
                        extension = extensionForRelativePath(planned.relativePath),
                        newContent = content,
                        settings = settings,
                    )
                } else {
                    content
                }
            }
            ExportPreviewSideEffect(
                type = planned.type,
                relativePath = planned.relativePath,
                action = planned.action,
                byteCount = previewContent?.toByteArray(Charsets.UTF_8)?.size ?: 0,
                content = previewContent,
                wouldWrite = planned.wouldWrite,
            )
        }

        val native = ExportPreviewDay(
            date = data.date,
            files = files,
            sideEffects = sideEffects,
            issues = if (files.isEmpty() && sideEffects.none { it.wouldWrite }) {
                listOf(ExportPreviewIssue(ExportPreviewIssueKind.NO_FILES_WRITTEN))
            } else {
                emptyList()
            },
        )
        if (native.issues.isEmpty() && native.sideEffects.isEmpty()) {
            observeAnalyticalV7Folder(AnalyticalV7FolderOperation.PREVIEW, data, settings, native.files, baseline)
            if (compareV5 && baseline != null && baseline.keys == settings.selectedExportFormats) {
                val composed = files.associate { it.format to FileExportManager.PublishedFile(baseline.getValue(it.format), it.content) }
                val observation = if (folderUri == null) V5DestinationObservation.DETACHED_PREVIEW
                else V5DestinationObservation.FOLDER_PREVIEW
                observeV5Destination(data, settings, observation, payloads, composed)
            }
        }
        return native
    }

    private fun distinctOutputPaths(plan: ExportArtifactPlan, extras: List<String>): Boolean {
        val paths = plan.items.map { it.relativePath } + extras
        return try {
            paths.forEach(::validateRelativePath)
            paths.map(::portableArtifactPathKey).distinct().size == paths.size
        } catch (_: IllegalArgumentException) { false }
    }

    private fun commitPlanAndIndividualEntries(folderUri: String, data: HealthData, settings: ExportSettings,
        plan: ExportArtifactPlan, notePath: String? = null): Boolean {
        val entries = individualEntrySideEffects(data, settings)
        if (!distinctOutputPaths(plan, entries.map { it.relativePath } + listOfNotNull(notePath))) return false
        if (!commitAuthoritativePlan(folderUri, plan, settings.writeMode)) return false
        return entries.all { entry -> fileExportManager.writeFileAtRelativePath(folderUri, entry.relativePath,
            entry.content.orEmpty(), settings.writeMode.toFileWriteMode()) }
    }

    private fun commitAuthoritativePlan(folderUri: String, plan: ExportArtifactPlan, writeMode: SettingsWriteMode): Boolean {
        val barrier = ExportCommitBarrier()
        val writes = plan.items.map { item ->
            if (item.writeMode != ExportArtifactWriteMode.overwrite) {
                barrier.markFailed()
                return false
            }
            val bytes = item.content
            val content = bytes.decodeToString()
            if (!content.encodeToByteArray().contentEquals(bytes)) {
                barrier.markFailed()
                return false
            }
            MaterializedPlanWrite(item.relativePath, content)
        }
        barrier.markMaterialized()

        for ((index, write) in writes.withIndex()) {
            if (index == 0) barrier.markCommitting()
            val success = try {
                fileExportManager.writeFileAtRelativePath(
                    folderUriString = folderUri,
                    relativePath = write.relativePath,
                    content = write.content,
                    writeMode = writeMode.toFileWriteMode(),
                )
            } catch (error: Throwable) {
                if (error is CancellationException || error.isFatalExportEngineFailure()) {
                    barrier.markFailed()
                    throw error
                }
                false
            }
            if (!success) {
                barrier.markFailed()
                return false
            }
        }

        if (writes.isEmpty()) {
            barrier.markFailed()
            return false
        }
        barrier.markCompleted()
        return true
    }

    private fun previewPlan(
        data: HealthData,
        plan: ExportArtifactPlan,
        formats: List<ExportFormat>,
        settings: ExportSettings, folderUri: String?,
    ): ExportPreviewDay {
        if (plan.items.size != formats.size) return planningFailurePreview(data)
        val files = plan.items.zip(formats).map { (item, format) ->
            val bytes = item.content
            val content = bytes.decodeToString()
            if (!content.encodeToByteArray().contentEquals(bytes)) return planningFailurePreview(data)
            val preview = contentAfterWriteMode(folderUri, item.relativePath, format.fileExtension, content, settings)
            ExportPreviewFile(
                format = format,
                relativePath = item.relativePath,
                byteCount = preview.encodeToByteArray().size,
                content = preview,
            )
        }
        val entries = individualEntrySideEffects(data, settings)
        if (!distinctOutputPaths(plan, entries.map { it.relativePath })) return planningFailurePreview(data)
        return ExportPreviewDay(
            date = data.date,
            files = files,
            sideEffects = entries.map { entry -> ExportPreviewSideEffect(type = entry.type, relativePath = entry.relativePath,
                action = entry.action, content = contentAfterWriteMode(folderUri, entry.relativePath, "md", entry.content.orEmpty(), settings),
                wouldWrite = true) },
            issues = if (files.isEmpty()) {
                listOf(ExportPreviewIssue(ExportPreviewIssueKind.NO_FILES_WRITTEN))
            } else {
                emptyList()
            },
        )
    }

    private fun planningFailurePreview(data: HealthData): ExportPreviewDay = ExportPreviewDay(
        date = data.date,
        failureReason = ExportFailureReason.UNKNOWN,
        issues = listOf(ExportPreviewIssue(ExportPreviewIssueKind.PLANNING_FAILED)),
    )

    override suspend fun hasExportFolder(): Boolean =
        settingsRepository.getExportFolderUri() != null

    override fun getExportFolderName(): String? {
        return null
    }

    private fun buildAggregateFiles(data: HealthData, settings: ExportSettings): List<PlannedAggregateFile> {
        val selectedFormats = settings.selectedExportFormats.sortedBy { it.ordinal }
        if (selectedFormats.isEmpty()) return emptyList()

        val subfolder = settings.aggregateSubfolderPath(data.date)
        val baseName = settings.formatFilename(data.date)

        return selectedFormats.map { format ->
            val fileName = when {
                format == ExportFormat.OBSIDIAN_BASES && ExportFormat.MARKDOWN in selectedFormats -> "${baseName}-bases"
                else -> baseName
            }
            val extension = format.fileExtension
            val content = contentForFormat(format, data, settings)
            PlannedAggregateFile(
                format = format,
                subfolder = subfolder,
                fileName = fileName,
                extension = extension,
                relativePath = relativePath(subfolder, "$fileName.$extension"),
                content = content,
            )
        }
    }

    private fun contentForFormat(format: ExportFormat, data: HealthData, settings: ExportSettings): String = when (format) {
        ExportFormat.MARKDOWN -> markdownExporter.export(
            data = data,
            includeMetadata = settings.includeMetadata,
            groupByCategory = settings.groupByCategory,
            customization = settings.formatCustomization,
            includeGranularData = settings.includeGranularData,
            detail = settings.exportDetailSelection(),
        )
        ExportFormat.OBSIDIAN_BASES -> obsidianBasesExporter.export(
            data = data,
            customization = settings.formatCustomization,
        )
        ExportFormat.JSON -> jsonExporter.export(
            data = data,
            customization = settings.formatCustomization,
            includeGranularData = settings.includeGranularData,
            detail = settings.exportDetailSelection(),
        )
        ExportFormat.CSV -> csvExporter.export(
            data = data,
            customization = settings.formatCustomization,
            includeGranularData = settings.includeGranularData,
            detail = settings.exportDetailSelection(),
        )
    }

    private fun buildSideEffects(
        folderUri: String?,
        data: HealthData,
        settings: ExportSettings,
        onMerged: ((ScopedNightPatchInput, String) -> Unit)? = null,
    ): List<PlannedSideEffect> = buildList {
        dailyNoteSideEffect(folderUri, data, settings, onMerged)?.let { add(it) }
        addAll(individualEntrySideEffects(data, settings))
    }

    private fun dailyNoteSideEffect(
        folderUri: String?,
        data: HealthData,
        settings: ExportSettings,
        onMerged: ((ScopedNightPatchInput, String) -> Unit)?,
    ): PlannedSideEffect? {
        val injectionSettings = settings.dailyNoteInjection
        if (!injectionSettings.enabled) return null

        val relativePath = injectionSettings.resolvedPath(data.date)
        fun failed() = PlannedSideEffect(ExportPreviewSideEffectType.DAILY_NOTE,relativePath,
            ExportPreviewSideEffectAction.DAILY_NOTE_FAILED,null,false)
        val strictNight = settings.executionSleepCaptureContext?.sleepDayAttribution == SleepDayAttribution.NIGHT_BEGINS
        val baseline = if (strictNight && folderUri != null) {
            try { validateRelativePath(relativePath); fileExportManager.inspectDurableFile(folderUri,relativePath) }
            catch (error: Exception) { rethrowCancellationOrFatal(error); return failed() }
        } else null
        val existing = try { when (baseline) {
            null -> folderUri?.let { fileExportManager.readFileAtRelativePath(it, relativePath) }
            FileExportManager.DurableFileInspection.Missing -> null
            is FileExportManager.DurableFileInspection.Found -> baseline.content.decodeToString(throwOnInvalidSequence=true)
            else -> return failed()
        } } catch (error: Exception) { rethrowCancellationOrFatal(error); return failed() }
        val scoped = existing?.let(dailyNoteInjector::hasScopedCapture) == true
        val (result, content) = dailyNoteInjector.injectCapturingScopedNightPatch(
            existingContent = existing,
            data = data,
            settings = injectionSettings,
            customization = settings.formatCustomization,
            metricSelection = settings.metricSelection,
            captureContext = settings.executionSleepCaptureContext,
            detail = settings.exportDetailSelection(),
            onMerged = onMerged,
        )

        return PlannedSideEffect(
            type = ExportPreviewSideEffectType.DAILY_NOTE,
            relativePath = relativePath,
            action = when (result) {
                InjectionResult.UPDATED -> ExportPreviewSideEffectAction.UPDATE_DAILY_NOTE
                InjectionResult.CREATED -> ExportPreviewSideEffectAction.CREATE_DAILY_NOTE
                InjectionResult.SKIPPED -> ExportPreviewSideEffectAction.SKIP_DAILY_NOTE
                InjectionResult.FAILED -> ExportPreviewSideEffectAction.DAILY_NOTE_FAILED
            },
            content = content,
            wouldWrite = result == InjectionResult.UPDATED || result == InjectionResult.CREATED,
            scopedNoteBaseline = baseline.takeIf { scoped },
        )
    }

    private fun individualEntrySideEffects(
        data: HealthData,
        settings: ExportSettings,
    ): List<PlannedSideEffect> {
        val trackingSettings = settings.individualTracking
        if (!trackingSettings.globalEnabled) return emptyList()

        return individualEntryExporter.exportEntries(
            data = data,
            settings = trackingSettings,
            customization = settings.formatCustomization,
        ).map { (entryPath, content) ->
            PlannedSideEffect(
                type = ExportPreviewSideEffectType.INDIVIDUAL_ENTRY,
                relativePath = entryPath,
                action = ExportPreviewSideEffectAction.WRITE_INDIVIDUAL_ENTRY,
                content = content,
                wouldWrite = true,
            )
        }
    }

    private fun durableStagingPath(relativePath: String, artifactId: String): String {
        val parent = relativePath.substringBeforeLast('/', missingDelimiterValue = "")
        val fileName = relativePath.substringAfterLast('/')
        val stagingName = ".$fileName.healthmd-${artifactId.take(24)}.pending"
        return listOf(parent, stagingName).filter { it.isNotBlank() }.joinToString("/")
    }

    private fun relativePath(subfolder: String?, fileName: String): String =
        listOfNotNull(subfolder?.trim('/').takeUnless { it.isNullOrBlank() }, fileName)
            .joinToString("/")

    private data class PreviewBaseline(val content: String?, val exists: Boolean, val confirmed: Boolean)

    private fun readPreviewBaseline(folderUri: String?, relativePath: String, mode: SettingsWriteMode): PreviewBaseline {
        if (folderUri == null) return PreviewBaseline(null, exists = false, confirmed = true)
        val read = fileExportManager.readPreviewFile(folderUri, relativePath)
        val exists = read.content != null || (mode == SettingsWriteMode.APPEND &&
            fileExportManager.fileExistsAtRelativePath(folderUri, relativePath))
        // An Append lookup can find a file that appeared after the initial read.
        val confirmed = read.content != null || (read.missing && !exists)
        return PreviewBaseline(read.content, exists, confirmed)
    }

    private fun contentAfterWriteMode(
        folderUri: String?,
        relativePath: String,
        extension: String,
        newContent: String,
        settings: ExportSettings,
        onBaseline: ((String?) -> Unit)? = null,
        previewBaseline: PreviewBaseline? = null,
    ): String {
        val captured = previewBaseline ?: onBaseline?.let { readPreviewBaseline(folderUri, relativePath, settings.writeMode) }
        val existing = if (captured != null) captured.content
        else if (folderUri != null && settings.writeMode != SettingsWriteMode.OVERWRITE)
            fileExportManager.readFileAtRelativePath(folderUri, relativePath)
        else null
        val existingFileExists = captured?.exists ?: (existing != null ||
            (folderUri != null && settings.writeMode == SettingsWriteMode.APPEND &&
                fileExportManager.fileExistsAtRelativePath(folderUri, relativePath)))

        if (captured?.confirmed == true) onBaseline?.invoke(existing)
        return when {
            settings.writeMode == SettingsWriteMode.APPEND && existing != null -> existing + "\n" + newContent
            settings.writeMode == SettingsWriteMode.APPEND && existingFileExists -> "\n" + newContent
            existing != null && settings.writeMode == SettingsWriteMode.UPDATE && extension.equals("md", ignoreCase = true) ->
                markdownMerger.merge(existing, newContent)
            else -> newContent
        }
    }

    private fun extensionForRelativePath(relativePath: String): String =
        relativePath.substringAfterLast('/').substringAfterLast('.', missingDelimiterValue = "txt")

    private fun SettingsWriteMode.toFileWriteMode(): FileExportManager.WriteMode = when (this) {
        SettingsWriteMode.OVERWRITE -> FileExportManager.WriteMode.OVERWRITE
        SettingsWriteMode.APPEND -> FileExportManager.WriteMode.APPEND
        SettingsWriteMode.UPDATE -> FileExportManager.WriteMode.UPDATE
    }

    private data class ScheduledFolderOperationIdentity(
        val operationId: String,
        val folderUri: String,
        val settingsSnapshotSha256: String,
        val enginePinJson: String,
        val ownerDates: List<String>,
    ) {
        fun toJournal(
            phase: ScheduledFolderJournalPhase,
            days: List<ScheduledFolderJournalDay> = emptyList(),
            failures: List<ScheduledFolderJournalFailure> = emptyList(),
        ): ScheduledFolderExportJournal {
            val journal = ScheduledFolderExportJournal(
                operationId = operationId,
                folderUri = folderUri,
                settingsSnapshotSha256 = settingsSnapshotSha256,
                enginePinJson = enginePinJson,
                ownerDates = ownerDates,
                phase = phase,
                days = days,
                captureFailures = failures,
            )
            return if (phase == ScheduledFolderJournalPhase.READY) {
                journal.copy(planSha256 = scheduledFolderImmutablePlanSha256(journal))
            } else {
                journal
            }
        }

        fun matches(journal: ScheduledFolderExportJournal): Boolean =
            operationId == journal.operationId &&
                folderUri == journal.folderUri &&
                settingsSnapshotSha256 == journal.settingsSnapshotSha256 &&
                enginePinJson == journal.enginePinJson &&
                ownerDates.all { it in journal.ownerDates }
    }

    private data class StagedScheduledFolderOperation(
        val identity: ScheduledFolderOperationIdentity,
        val dates: List<LocalDate>,
        val mayCompareCreatedCapture: Boolean,
        val plans: LinkedHashMap<LocalDate, ExportArtifactPlan> = linkedMapOf(),
    )

    private fun ScheduledFolderExportJournal.canResume(requestedOwnerDates: List<String>): Boolean {
        val requested = requestedOwnerDates.toSet()
        val unresolved = days
            .filter { day ->
                day.artifacts.any { artifact ->
                    artifact.state != ScheduledFolderArtifactState.ACKNOWLEDGED
                }
            }
            .mapTo(linkedSetOf()) { it.ownerDate }
        return requested.all { it in ownerDates } && requested.containsAll(unresolved)
    }

    private fun ScheduledFolderExportJournal.replacingArtifact(
        dayIndex: Int,
        artifactIndex: Int,
        artifact: ScheduledFolderJournalArtifact,
    ): ScheduledFolderExportJournal {
        val updatedDays = days.toMutableList()
        val day = updatedDays[dayIndex]
        val updatedArtifacts = day.artifacts.toMutableList()
        updatedArtifacts[artifactIndex] = artifact
        updatedDays[dayIndex] = day.copy(artifacts = updatedArtifacts)
        return copy(days = updatedDays)
    }

    private data class MaterializedPlanWrite(
        val relativePath: String,
        val content: String,
    )

    private data class PlannedAggregateFile(
        val format: ExportFormat,
        val subfolder: String?,
        val fileName: String,
        val extension: String,
        val relativePath: String,
        val content: String,
    )

    private data class PlannedSideEffect(
        val type: ExportPreviewSideEffectType,
        val relativePath: String,
        val action: ExportPreviewSideEffectAction,
        val content: String?,
        val wouldWrite: Boolean,
        val scopedNoteBaseline: FileExportManager.DurableFileInspection? = null,
    )

    private fun rethrowCancellationOrFatal(error: Throwable) {
        if (error is CancellationException || error.isFatalExportEngineFailure()) throw error
    }
}
