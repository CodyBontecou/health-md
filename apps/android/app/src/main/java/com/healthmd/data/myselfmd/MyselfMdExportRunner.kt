package com.healthmd.data.myselfmd

import com.healthmd.data.automationrun.AutomationRunRepository
import com.healthmd.data.export.AgentDataGatewayExportRunner
import com.healthmd.data.export.AgentDataIngestAuthorization
import com.healthmd.domain.automationrun.AutomationRun
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.AgentDataArtifactOutcome
import com.healthmd.domain.model.AgentDataRejectionCodes
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.rawexport.ExportMode
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import java.time.LocalDate
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import timber.log.Timber

/**
 * Sends one automation's run to myself.md: the Agent Data v1 upload path with the automation's
 * upload credential, and a Recent runs record (automation-runs-v1) for every run. Mirrors the iOS
 * `MyselfMdExportRunner`.
 */
/** The first day with Health data, for "Also send history: Everything" and clipping a range. */
fun interface MyselfMdFirstRecordSource {
    suspend fun firstRecordDate(): LocalDate?
}

@Singleton
class MyselfMdExportRunner @Inject constructor(
    private val gatewayRunner: AgentDataGatewayExportRunner,
    private val connections: MyselfMdConnectionStore,
    private val runs: AutomationRunRepository,
    private val distributionPolicy: DistributionPolicy,
    private val api: MyselfMdApiClient,
    private val firstRecords: MyselfMdFirstRecordSource,
) {
    /** Where uploads go; a test seam for the e2e build's in-app server. */
    internal var baseUrlOverride: String? = null

    suspend fun exportDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        profileId: String?,
        trigger: AutomationRun.Trigger,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)? = null,
        now: () -> Long = System::currentTimeMillis,
    ): ExportResult {
        val ownerDates = dates.distinct().sorted()
        val metricCount = settings.metricSelection.enabledCount
        val runId = UUID.randomUUID().toString()

        // F-Droid hides myself.md (no Play purchase to prove); a stray profile never sends.
        if (!distributionPolicy.purchasesAvailable) {
            return failed(ownerDates, ExportFailureReason.PAYWALL_REQUIRED)
        }
        val automationId = profileId?.takeIf(AutomationRun::isValidId)
        val credential = profileId?.let(connections::credential)
        if (automationId == null || credential == null || connections.records.value[profileId]?.isSignedOut != false) {
            // Nothing to send with: the run is Signed out until the person signs in.
            automationId?.let {
                record(runId, it, trigger, metricCount, now(), ownerDates.mapIndexed { index, day ->
                    AutomationRun.Artifact(
                        day.toString(),
                        if (index == 0) AutomationRun.ArtifactResult.UNAUTHORIZED else AutomationRun.ArtifactResult.NOT_ATTEMPTED,
                    )
                })
            }
            return failed(ownerDates, ExportFailureReason.MYSELFMD_SIGNED_OUT)
        }

        val recordsSettings = recordsSettings(settings)
        suspend fun send(
            sendDates: List<LocalDate>,
            purpose: AgentDataIngestAuthorization.Purpose,
            progress: ((current: Int, total: Int, dateString: String) -> Unit)?,
        ): ExportResult = gatewayRunner.exportDates(
            dates = sendDates,
            settings = recordsSettings,
            onProgress = progress,
            signedIn = AgentDataGatewayExportRunner.SignedInIngest(
                baseUrl = baseUrlOverride ?: MyselfMdService.baseUrl.toString(),
                authorization = AgentDataIngestAuthorization(uploadCredential = credential, purpose = purpose),
            ),
        )

        // One bar for the whole run (iOS #992): when history may follow, the run's own days don't
        // fill it, and history counts on after them.
        val historyMayFollow = connections.records.value[profileId]?.let {
            it.historyRange != MyselfMdHistoryRange.NONE && (it.historyQueuedAtMillis == null || it.historyNext != null)
        } == true
        val ownProgress: ((Int, Int, String) -> Unit)? = onProgress?.let { report ->
            if (historyMayFollow) { current, total, day -> report(current, total + 1, day) } else report
        }
        val result = send(
            ownerDates,
            if (trigger == AutomationRun.Trigger.MANUAL) {
                AgentDataIngestAuthorization.Purpose.MANUAL
            } else {
                AgentDataIngestAuthorization.Purpose.SCHEDULED
            },
            ownProgress,
        )
        // A run that failed before uploading (capture or rendering) still gets a row.
        val artifacts = result.runArtifacts().ifEmpty {
            if (result.totalCount == 0) emptyList()
            else ownerDates.map { AutomationRun.Artifact(it.toString(), AutomationRun.ArtifactResult.FAILED) }
        }.toMutableList()
        val results = mutableListOf(result)

        // History goes after the run's own days, and only while myself.md still takes uploads:
        // signed out, storage full or a missing guardian approval end the run here.
        val stopped = artifacts.any { it.result in STOPS }
        if (!stopped && !result.wasCancelled && currentCoroutineContext().isActive) {
            planHistoryOnce(profileId, credential, settings, now)
            val history = sendHistory(
                profileId = profileId,
                skipping = ownerDates.toSet(),
                limit = MyselfMdHistory.daysPerRun(trigger),
                onProgress = onProgress,
                countedBefore = ownerDates.size,
            ) { day -> send(listOf(day), AgentDataIngestAuthorization.Purpose.BACKFILL, null) }
            artifacts += history.first
            results += history.second
        }

        record(runId, automationId, trigger, metricCount, now(), artifacts)
        if (artifacts.any { it.result == AutomationRun.ArtifactResult.UNAUTHORIZED }) {
            connections.update(profileId) { it.copy(signedOutAtMillis = now()) }
        }
        return if (results.size == 1) result else combined(results)
    }

    /**
     * The first run that can send plans the chosen history once: `range` days ending yesterday in
     * the capture time zone, clipped to the first Health record and the plan's
     * `backfill.earliest_date`. The plan stays on the connection; the picker is not offered again.
     */
    private suspend fun planHistoryOnce(profileId: String, credential: String, settings: ExportSettings, now: () -> Long) {
        val record = connections.records.value[profileId] ?: return
        if (record.historyQueuedAtMillis != null || record.historyRange == MyselfMdHistoryRange.NONE) return
        val firstRecord = try {
            firstRecords.firstRecordDate()
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            Timber.w("First Health record unknown: %s", error.javaClass.simpleName)
            null
        }
        val earliest = try {
            api.status(credential).backfill?.earliestDate
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            // The ingest answer still enforces the plan's limit; the plan just starts at the range.
            Timber.w("myself.md backfill limit unknown: %s", error.javaClass.simpleName)
            null
        }
        val plan = MyselfMdHistory.plan(record.historyRange, gatewayRunner.today(settings), firstRecord, earliest)
        connections.update(profileId) { it.startingHistory(plan, now()) }
    }

    /**
     * Sends queued history newest first, one day per request, and moves the connection's cursor
     * after each day. Stops at the first day that isn't fully accepted; that day stays queued for
     * the next run. Days this run already sent and days without Health data only move the cursor.
     */
    private suspend fun sendHistory(
        profileId: String,
        skipping: Set<LocalDate>,
        limit: Int,
        onProgress: ((current: Int, total: Int, dateString: String) -> Unit)?,
        countedBefore: Int,
        send: suspend (LocalDate) -> ExportResult,
    ): Pair<List<AutomationRun.Artifact>, List<ExportResult>> {
        val record = connections.records.value[profileId] ?: return emptyList<AutomationRun.Artifact>() to emptyList()
        val next = record.historyNextDate ?: return emptyList<AutomationRun.Artifact>() to emptyList()
        val from = record.historyFromDate ?: return emptyList<AutomationRun.Artifact>() to emptyList()
        val days = MyselfMdHistory.days(next, from, limit)
        val artifacts = mutableListOf<AutomationRun.Artifact>()
        val results = mutableListOf<ExportResult>()
        // The run's own days were counted already; a history day that is one of them isn't again.
        val total = countedBefore + days.count { it !in skipping }
        var counted = countedBefore
        for (day in days) {
            if (!currentCoroutineContext().isActive) break
            val advanced = MyselfMdHistory.next(day, from)
            if (day in skipping) {
                connections.update(profileId) { it.advancingHistory(advanced) }
                continue
            }
            counted += 1
            onProgress?.invoke(counted, total, day.toString())
            val result = send(day)
            val dayArtifacts = result.runArtifacts()
            if (dayArtifacts.isEmpty()) {
                val isEmptyDay = result.failedDateDetails.isNotEmpty() &&
                    result.failedDateDetails.all { it.reason == ExportFailureReason.NO_HEALTH_DATA }
                if (isEmptyDay || result.totalCount == 0) {
                    connections.update(profileId) { it.advancingHistory(advanced) }
                    continue
                }
                artifacts += AutomationRun.Artifact(day.toString(), AutomationRun.ArtifactResult.FAILED)
                results += result
                break
            }
            artifacts += dayArtifacts
            results += result
            if (dayArtifacts.any { it.result == AutomationRun.ArtifactResult.HISTORY_LIMIT }) {
                // Older than the plan keeps (a stale plan): every older day is refused too, so
                // history ends here instead of asking again on every run.
                connections.update(profileId) { it.endingHistory(day) }
                break
            }
            if (result.wasCancelled || dayArtifacts.any { it.result != AutomationRun.ArtifactResult.ACCEPTED }) break
            connections.update(profileId) { it.advancingHistory(advanced) }
        }
        return artifacts to results
    }

    /** One result for the run's own days plus its history days. */
    private fun combined(results: List<ExportResult>): ExportResult = results.first().copy(
        successCount = results.sumOf { it.successCount },
        totalCount = results.sumOf { it.totalCount },
        failedDateDetails = results.flatMap { it.failedDateDetails },
        wasCancelled = results.any { it.wasCancelled },
        artifactCount = results.sumOf { it.artifactCount },
        remainingDates = results.flatMap { it.remainingDates }.toSet(),
        agentDataOutcomes = results.flatMap { it.agentDataOutcomes },
    )

    private fun ExportResult.runArtifacts(): List<AutomationRun.Artifact> = agentDataOutcomes.map {
        // `transient` through every retry counts as failed; the fix-and-reupload codes as rejected.
        val result = if (it.state == AgentDataArtifactOutcome.State.REJECTED && it.rejectionCode == AgentDataRejectionCodes.TRANSIENT) {
            AutomationRun.ArtifactResult.FAILED
        } else {
            it.state.toRunResult()
        }
        AutomationRun.Artifact(it.ownerDate.toString(), result)
    }

    /**
     * Forgets a deleted automation: deletes its Recent runs, revokes its upload credential
     * (best effort: offline, the credential still only uploads for this device and automation)
     * and removes its connection. Data already in myself.md stays there.
     */
    suspend fun forgetAutomation(profileId: String) = withContext(NonCancellable) {
        try {
            runs.deleteAutomation(profileId)
        } catch (error: Exception) {
            Timber.w("Recent runs not deleted: %s", error.javaClass.simpleName)
        }
        val credential = connections.credential(profileId)
        if (credential != null) {
            try {
                api.disconnect(credential)
            } catch (error: Exception) {
                Timber.w("myself.md connection not revoked: %s", error.javaClass.simpleName)
            }
        }
        connections.remove(profileId)
    }

    /** The fixed "myself.md records" format: one JSON record per day, whatever the automation's formats. */
    private fun recordsSettings(settings: ExportSettings): ExportSettings = settings.copy(
        exportTarget = ExportTarget.MYSELF_MD,
        exportMode = ExportMode.COMPATIBILITY,
        exportFormats = setOf(ExportFormat.JSON),
        exportFormat = ExportFormat.JSON,
    )

    private suspend fun record(
        runId: String,
        automationId: String,
        trigger: AutomationRun.Trigger,
        metricCount: Int,
        finishedAtMillis: Long,
        artifacts: List<AutomationRun.Artifact>,
    ) {
        try {
            runs.record(
                AutomationRun.make(
                    runId = runId,
                    automationId = automationId,
                    trigger = trigger,
                    destination = AutomationRun.Destination.MYSELF_MD,
                    finishedAt = AutomationRun.formatInstant(finishedAtMillis),
                    metricCount = metricCount,
                    artifacts = artifacts,
                ),
            )
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            // Display history only: a run that can't be recorded must not fail the export.
            Timber.w("Recent runs record skipped: %s", error.javaClass.simpleName)
        }
    }

    private fun failed(dates: List<LocalDate>, reason: ExportFailureReason) = ExportResult(
        successCount = 0,
        totalCount = dates.size,
        failedDateDetails = dates.map { FailedDateDetail(it, reason) },
        target = ExportTarget.MYSELF_MD,
    )

    private companion object {
        val STOPS = setOf(
            AutomationRun.ArtifactResult.UNAUTHORIZED,
            AutomationRun.ArtifactResult.QUOTA_EXCEEDED,
            AutomationRun.ArtifactResult.CONSENT_REQUIRED,
            AutomationRun.ArtifactResult.HISTORY_LIMIT,
        )
    }

    private fun AgentDataArtifactOutcome.State.toRunResult(): AutomationRun.ArtifactResult = when (this) {
        AgentDataArtifactOutcome.State.ACCEPTED -> AutomationRun.ArtifactResult.ACCEPTED
        AgentDataArtifactOutcome.State.REJECTED -> AutomationRun.ArtifactResult.REJECTED
        AgentDataArtifactOutcome.State.UPLOAD_FAILED -> AutomationRun.ArtifactResult.FAILED
        AgentDataArtifactOutcome.State.UNAUTHORIZED -> AutomationRun.ArtifactResult.UNAUTHORIZED
        AgentDataArtifactOutcome.State.CONSENT_REQUIRED -> AutomationRun.ArtifactResult.CONSENT_REQUIRED
        AgentDataArtifactOutcome.State.QUOTA_EXCEEDED -> AutomationRun.ArtifactResult.QUOTA_EXCEEDED
        AgentDataArtifactOutcome.State.HISTORY_LIMIT -> AutomationRun.ArtifactResult.HISTORY_LIMIT
        AgentDataArtifactOutcome.State.NOT_ATTEMPTED -> AutomationRun.ArtifactResult.NOT_ATTEMPTED
    }
}
