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
import kotlinx.coroutines.withContext
import timber.log.Timber

/**
 * Sends one automation's run to myself.md: the Agent Data v1 upload path with the automation's
 * upload credential, and a Recent runs record (automation-runs-v1) for every run. Mirrors the iOS
 * `MyselfMdExportRunner`.
 */
@Singleton
class MyselfMdExportRunner @Inject constructor(
    private val gatewayRunner: AgentDataGatewayExportRunner,
    private val connections: MyselfMdConnectionStore,
    private val runs: AutomationRunRepository,
    private val distributionPolicy: DistributionPolicy,
    private val api: MyselfMdApiClient,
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

        val result = gatewayRunner.exportDates(
            dates = ownerDates,
            settings = recordsSettings(settings),
            onProgress = onProgress,
            signedIn = AgentDataGatewayExportRunner.SignedInIngest(
                baseUrl = baseUrlOverride ?: MyselfMdService.baseUrl.toString(),
                authorization = AgentDataIngestAuthorization(
                    uploadCredential = credential,
                    purpose = if (trigger == AutomationRun.Trigger.MANUAL) {
                        AgentDataIngestAuthorization.Purpose.MANUAL
                    } else {
                        AgentDataIngestAuthorization.Purpose.SCHEDULED
                    },
                ),
            ),
        )

        val artifacts = result.agentDataOutcomes.map {
            // `transient` through every retry counts as failed; the fix-and-reupload codes as rejected.
            val result = if (it.state == AgentDataArtifactOutcome.State.REJECTED && it.rejectionCode == AgentDataRejectionCodes.TRANSIENT) {
                AutomationRun.ArtifactResult.FAILED
            } else {
                it.state.toRunResult()
            }
            AutomationRun.Artifact(it.ownerDate.toString(), result)
        }
        record(
            runId, automationId, trigger, metricCount, now(),
            // A run that failed before uploading (capture or rendering) still gets a row.
            artifacts.ifEmpty {
                if (result.totalCount == 0) emptyList()
                else ownerDates.map { AutomationRun.Artifact(it.toString(), AutomationRun.ArtifactResult.FAILED) }
            },
        )
        if (artifacts.any { it.result == AutomationRun.ArtifactResult.UNAUTHORIZED }) {
            connections.update(profileId) { it.copy(signedOutAtMillis = now()) }
        }
        return result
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

    private fun AgentDataArtifactOutcome.State.toRunResult(): AutomationRun.ArtifactResult = when (this) {
        AgentDataArtifactOutcome.State.ACCEPTED -> AutomationRun.ArtifactResult.ACCEPTED
        AgentDataArtifactOutcome.State.REJECTED -> AutomationRun.ArtifactResult.REJECTED
        AgentDataArtifactOutcome.State.UPLOAD_FAILED -> AutomationRun.ArtifactResult.FAILED
        AgentDataArtifactOutcome.State.UNAUTHORIZED -> AutomationRun.ArtifactResult.UNAUTHORIZED
        AgentDataArtifactOutcome.State.CONSENT_REQUIRED -> AutomationRun.ArtifactResult.CONSENT_REQUIRED
        AgentDataArtifactOutcome.State.QUOTA_EXCEEDED -> AutomationRun.ArtifactResult.QUOTA_EXCEEDED
        AgentDataArtifactOutcome.State.NOT_ATTEMPTED -> AutomationRun.ArtifactResult.NOT_ATTEMPTED
    }
}
