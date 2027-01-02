package com.healthmd.data.scheduler

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.hilt.work.HiltWorker
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.healthmd.HealthMdApplication
import com.healthmd.diagnostics.Diagnostics
import com.healthmd.diagnostics.diagnosticOutcome
import com.healthmd.diagnostics.DiagnosticEventID
import com.healthmd.diagnostics.DiagnosticField
import com.healthmd.diagnostics.DiagnosticValue
import com.healthmd.R
import com.healthmd.data.export.AgentDataGatewayExportRunner
import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.ExportAwakeCoordinator
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.data.export.RawSnapshotExportRunner
import com.healthmd.data.export.RawSnapshotService
import com.healthmd.data.drive.GoogleDriveErrorId
import com.healthmd.data.drive.GoogleDriveExportOrchestrator
import com.healthmd.data.drive.GoogleDriveRecoveryWorker
import com.healthmd.data.drive.serialId
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.model.APIExportEndpoint
import com.healthmd.domain.model.AgentDataGatewayEndpoint
import com.healthmd.domain.model.EXPORT_FOLDER_ROOT_TARGET_LABEL
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.finishedDates
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.data.scheduler.incremental.IncrementalScheduledExportRuntime
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.forCaptureOperation
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.presentation.MainActivity
import com.healthmd.presentation.navigation.NavDestination
import com.healthmd.rawexport.ExportMode
import com.healthmd.util.runCatchingCancellable
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import timber.log.Timber
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.LocalDate
import java.util.UUID

internal fun scheduledProfileHistoryTargetLabel(profile: ExportProfile): String =
    when (profile.target) {
        ExportTarget.GOOGLE_DRIVE -> "Google Drive"
        ExportTarget.DEVICE_FOLDER ->
            profile.folderDisplayName?.trim()?.takeIf { it.isNotEmpty() }
                ?: EXPORT_FOLDER_ROOT_TARGET_LABEL
        ExportTarget.API_ENDPOINT ->
            APIExportEndpoint.redactedDescription(profile.apiEndpointUrl.orEmpty())
        ExportTarget.AGENT_DATA_GATEWAY ->
            AgentDataGatewayEndpoint.redactedDescription(profile.agentDataGatewayUrl.orEmpty())
    }

internal fun shouldRequireExistingProfileFolderJournal(
    pendingOperationId: String?,
    isPendingResidual: Boolean,
    runAttemptCount: Int,
): Boolean = pendingOperationId != null ||
    (runAttemptCount > 0 && !isPendingResidual)

/**
 * Dates to send when a receiver plan chose the completed days. The plan covers days before the
 * boundary and Today Refresh; an Include Today run's own [fireDay] was incomplete when it fired,
 * so it is always sent, whatever the receiver already holds.
 */
internal fun receiverSelectedDates(
    due: ScheduledProfileEntry.DueOccurrence,
    residual: List<LocalDate>,
    planToday: LocalDate,
    fireDay: LocalDate,
): List<LocalDate> {
    val planned = residual.filter { it in due.exportDates || (due.refreshSlotMillis != null && it == planToday) }
    val ownDay = fireDay.takeIf { due.includesFireDay && it in due.exportDates }
    return (planned + listOfNotNull(ownDay)).distinct().sorted()
}

/**
 * Executes one due occurrence for one scheduled export profile (Android phase-6 runtime).
 *
 * Deliberately simpler than the single-schedule [ExportWorker] admission machine: WorkManager
 * unique-work identity (`profile-export-<profileId>`) is the in-flight guard (a second occurrence
 * waits or is dropped per [ProfileRunOverlapPolicy]), backoff retries the same durable operation ids, and catch-up math derives uncovered dates from the entry's
 * `lastSuccessEpochMillis`. Frozen output settings and fail-closed destination validation come
 * from the same [com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot] lifecycle.
 */
@HiltWorker
class ScheduledProfileExportWorker @AssistedInject constructor(
    @Assisted appContext: Context,
    @Assisted workerParams: WorkerParameters,
    private val settingsRepository: SettingsRepository,
    private val healthRepository: HealthRepository,
    private val exportRepository: ExportRepository,
    private val exportHistoryRepository: ExportHistoryRepository,
    private val apiEndpointExportRunner: APIEndpointExportRunner,
    private val agentDataGatewayExportRunner: AgentDataGatewayExportRunner,
    private val rawSnapshotExportRunner: RawSnapshotService,
    private val profileRepository: ExportProfileRepository,
    private val entryStore: ScheduledProfileEntryStore,
    private val snapshotFactory: ScheduledProfileSnapshotFactory,
    private val folderAdoption: ProfileFolderAdoptionScope,
    private val profileScheduler: dagger.Lazy<ScheduledProfileScheduler>,
    private val googleDriveExportOrchestrator: GoogleDriveExportOrchestrator,
    private val entitlementRepository: EntitlementRepository,
    private val distributionPolicy: DistributionPolicy,
    private val incrementalExport: IncrementalScheduledExportRuntime,
    private val receiverCredentials: com.healthmd.data.export.APIExportCredentialStore = com.healthmd.data.export.EncryptedAPIExportCredentialStore(appContext),
) : CoroutineWorker(appContext, workerParams) {

    /** Set once this attempt has exported a frozen residual and saved the outcome. */
    private var finishedResidual: FinishedResidual? = null

    private data class FinishedResidual(val recoveryGeneration: Long, val isResolved: Boolean)

    override suspend fun doWork(): Result {
        val identity = mapOf(DiagnosticField.OPERATION_ID to DiagnosticValue.Text(id.toString()), DiagnosticField.TRIGGER to DiagnosticValue.Text("background_task"))
        Diagnostics.record(DiagnosticEventID.ATTEMPT_STARTED, identity)
        return try {
            val result = if (!inputData.getString(INPUT_PROFILE_ID).isNullOrBlank()) {
                withScheduledExportForeground(getForegroundInfo()) { doWorkManaged() }
            } else {
                doWorkManaged()
            }
            Diagnostics.record(DiagnosticEventID.WORKER_RESULT, identity + (DiagnosticField.REASON to DiagnosticValue.Text(result.diagnosticOutcome())))
            releaseQueuedOccurrence(result)
        } finally {
            Diagnostics.record(DiagnosticEventID.ATTEMPT_FINISHED, identity)
            ScheduledExportCancellationCoordinator.finish(id)
        }
    }

    private suspend fun doWorkManaged(): Result {
        val profileId = inputData.getString(INPUT_PROFILE_ID)
        if (profileId.isNullOrBlank()) return Result.failure()

        val outcome = ExportAwakeCoordinator.shared.whileExporting {
            runForProfile(profileId)
        }

        // A residual is only one of the things that can be due. Retries still own theirs.
        finishedResidual?.takeIf { outcome !is Result.Retry }?.let { finished ->
            runCatchingCancellable { continueAfterResidual(profileId, finished) }
                .onFailure { Timber.e(it, "Could not continue the profile schedule profileId=%s", profileId) }
        }

        // Always re-arm the next occurrence for this entry, even after failures:
        // catch-up math covers the gap via lastSuccessEpochMillis.
        runCatchingCancellable { profileScheduler.get().reconcile() }
        return outcome
    }

    /** After a failure the groups that are left wait for the next alarm; only newer work goes on. */
    private suspend fun continueAfterResidual(profileId: String, finished: FinishedResidual) {
        val deferredThrough = if (finished.isResolved) {
            deferredThroughMillis()
        } else {
            entryStore.entry(profileId)?.pendingExports?.maxOfOrNull { it.fireAtMillis }
        }
        profileScheduler.get().continueExport(profileId, finished.recoveryGeneration, deferredThrough)
    }

    private fun deferredThroughMillis(): Long? =
        inputData.getLong(INPUT_DEFERRED_THROUGH, Long.MIN_VALUE).takeIf { it != Long.MIN_VALUE }

    /**
     * WorkManager fails everything chained behind failed work. An occurrence queued behind this
     * one still has to run, as on iOS, so a terminal failure (already recorded in history) then
     * ends the attempt without failing the chain.
     */
    private suspend fun releaseQueuedOccurrence(result: Result): Result {
        if (result !is Result.Failure) return result
        val profileId = inputData.getString(INPUT_PROFILE_ID)?.takeIf { it.isNotBlank() } ?: return result
        val queued = runCatchingCancellable { profileScheduler.get().hasQueuedExport(profileId) }
            .getOrDefault(false)
        return if (queued) Result.success(result.outputData) else result
    }

    override suspend fun getForegroundInfo(): ForegroundInfo {
        ScheduledExportCancellationCoordinator.prepare(id)
        val notificationID = ScheduledExportCancellationCoordinator.foregroundNotificationID(id)
        val notification = ScheduledExportProgressNotification.build(applicationContext, id, notificationID)
        val foregroundServiceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        } else 0
        return ForegroundInfo(notificationID, notification, foregroundServiceType)
    }

    private suspend fun runForProfile(profileId: String): Result {
        val entry = entryStore.entry(profileId)
        if (entry == null || !entry.isEnabled) {
            Timber.i("Profile occurrence skipped: entry missing or disabled profileId=%s", profileId)
            return Result.success()
        }
        // Existing pre-discard WorkManager requests default to generation zero. A late alarm
        // or backoff from a discarded generation must not become a new capture.
        if (inputData.getLong(INPUT_RECOVERY_GENERATION, 0L) != entry.recoveryGeneration) {
            return Result.success()
        }
        val storedProfile = profileRepository.profileById(profileId)
        if (storedProfile == null) {
            // Cross-platform rule: never run the wrong profile; disable the orphaned entry.
            Timber.w("Profile occurrence profile missing, disabling entry profileId=%s", profileId)
            entryStore.updateForGeneration(profileId, entry.recoveryGeneration) { it.copy(isEnabled = false) }
            return Result.success()
        }
        val blocked = runCatchingCancellable {
            profileRepository.isSharedSetupV2Blocked(profileId)
        }.getOrElse {
            // An unreadable gate must never turn into permission to execute.
            Timber.e(it, "Could not verify imported profile execution gate")
            true
        }
        if (blocked) {
            entryStore.updateForGeneration(profileId, entry.recoveryGeneration) { it.copy(isEnabled = false) }
            return Result.failure(
                workDataOf(OUTPUT_PROFILE_ERROR to PROFILE_REBIND_REQUIRED),
            )
        }

        val nowMillis = System.currentTimeMillis()
        var due = ScheduledProfileOccurrenceMath.dueOccurrence(entry, nowMillis, deferredThroughMillis())
            ?: return Result.success() // Nothing actionable (no boundary passed or fully caught up).
        val startedFromResidual = due.pendingExport != null
        if (due.pendingExport?.receiverPlanId == com.healthmd.data.receivercoverage.ReceiverCoverageSnapshot.QUARANTINED_PLAN_ID) {
            // An inconsistent receiver record is kept for explicit recovery. Never capture or
            // upload from it, and never disable the entry or touch other profiles.
            Timber.e("Profile occurrence blocked: receiver pending export needs recovery profileId=%s", profileId)
            return Result.failure()
        }
        var profile = due.pendingExport?.asFrozenProfile(storedProfile) ?: storedProfile
        val current = settingsRepository.getExportSettings()
        var receiverConfiguration = if (due.pendingExport != null) due.pendingExport?.receiverCoverageJson
            else if (profile.target == ExportTarget.API_ENDPOINT &&
                com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec.decodeOrNull(profile.settingsSnapshotJson)?.exportMode == ExportMode.COMPATIBILITY)
                ReceiverCoverageRuntime.configuration(applicationContext, profileId) else null
        val freshProfile = if (due.pendingExport == null) {
            try {
                snapshotFactory.captureForNewOccurrence(storedProfile, current, entry.zone, healthRepository, forceFresh = receiverConfiguration != null)
            } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (_: Exception) { return Result.retry() }
        } else profile
        if (freshProfile != null) {
            profile = freshProfile
            if (due.pendingExport == null) {
                // Before the occurrence is admitted, so a retry keeps exactly the planned days. A
                // receiver that reports its own coverage picks the days itself.
                if (receiverConfiguration == null && hasCompletedDays(due)) {
                    snapshotFactory.restoreForRun(profile, current, entry.lookbackDays)?.let { planned ->
                        due = due.copy(exportDates = incrementalExport.plan(
                            due = due,
                            operationId = operationId(profileId, due),
                            storedProfile = storedProfile,
                            occurrenceProfile = freshProfile,
                            settings = planned,
                            today = Instant.ofEpochMilli(nowMillis).atZone(entry.zone).toLocalDate(),
                        ))
                    }
                }
                val accepted = com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec.decodeOrNull(profile.settingsSnapshotJson)
                if (accepted?.providerCaptureAuthority != null || receiverConfiguration != null) {
                    val receiverDestination = receiverConfiguration?.let { configuration ->
                        try {
                            ReceiverCoverageRuntime(applicationContext, receiverCredentials, entitlementRepository).destination(
                                configuration, profile.apiEndpointUrl ?: current.apiEndpointUrl,
                                profile.settingsSnapshotJson, requireNotNull(accepted).ianaTimeZone)
                        } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
                        catch (_: ReceiverCoverageRuntime.SelectionUnavailable) {
                            // New occurrence only: its scope is bound to another output profile or
                            // the snapshot has no source authority. Admit an ordinary full lookback.
                            Timber.w("Receiver selection unavailable for this occurrence; using full lookback")
                            null
                        }
                        catch (_: Exception) { return boundedRetry() }
                    }
                    if (receiverDestination == null) receiverConfiguration = null
                    // Without receiver selection only a source-authority snapshot needs an admission.
                    if (receiverDestination != null || accepted?.providerCaptureAuthority != null) {
                        val pending = ScheduledProfilePendingExport(id = operationId(profileId, due),
                            ownerEpochDays = due.exportDates.map(LocalDate::toEpochDay).distinct().sorted(),
                            fireAtMillis = due.fireAtMillis, settingsSnapshotJson = if (receiverDestination != null)
                                com.healthmd.data.receivercoverage.ReceiverCoverageSnapshot.wrap(profile.settingsSnapshotJson,
                                    requireNotNull(receiverConfiguration), operationId(profileId, due), receiverDestination.preflight.destinationBinding,
                                    receiverDestination.fingerprint) else profile.settingsSnapshotJson,
                            target = profile.target, profileName = profile.name, apiEndpointUrl = profile.apiEndpointUrl,
                            agentDataGatewayUrl = profile.agentDataGatewayUrl, folderUri = profile.folderUri,
                            folderDisplayName = profile.folderDisplayName, destinationId = profile.destinationId,
                            refreshSlotMillis = due.refreshSlotMillis,
                            includesFireDay = due.includesFireDay,
                            receiverCoverageJson = receiverConfiguration,
                            receiverDestinationBinding = receiverDestination?.preflight?.destinationBinding,
                            receiverDestinationFingerprint = receiverDestination?.fingerprint,
                            receiverPlanId = operationId(profileId, due).takeIf { receiverConfiguration != null })
                        if (!entryStore.admitOccurrence(entry, pending)) return Result.retry()
                        due = due.copy(pendingExport = pending)
                        profile = pending.asFrozenProfile(profile)
                    }
                }
            }
        }
        val settings = freshProfile?.let { snapshotFactory.restoreForRun(profile, current, entry.lookbackDays) }
        if (settings == null) {
            Timber.e("Profile snapshot invalid, disabling entry profileId=%s", profileId)
            recordHistory(
                profile = profile,
                dates = due.exportDates,
                result = ExportResult(
                    successCount = 0,
                    totalCount = due.exportDates.size,
                    failedDateDetails = due.exportDates.map {
                        FailedDateDetail(it, ExportFailureReason.UNKNOWN)
                    },
                ),
                failureReason = ExportFailureReason.UNKNOWN,
                warning = "profile_snapshot_invalid",
                operationId = operationId(profileId, due),
            )
            entryStore.updateForGeneration(profileId, entry.recoveryGeneration) { it.copy(isEnabled = false) }
            showFailureNotification(profile.name)
            return Result.failure()
        }

        var dates = due.exportDates
        // Today Refresh bookkeeping: the occurrence may carry today's partial file alongside
        // completed-day catch-up. Refresh-only runs must not advance the completed-day frontier.
        val refreshSlotMillis = due.refreshSlotMillis
        val refreshZone = if (due.pendingExport?.refreshSlotMillis != null)
            requireNotNull(settings.executionSleepCaptureContext).zoneId else entry.zone
        val refreshDate = refreshSlotMillis
            ?.let { slot -> Instant.ofEpochMilli(slot).atZone(refreshZone).toLocalDate() }
        val hasCompletedDayWork = refreshDate == null || dates.any { it != refreshDate }
        entitlementRepository.refresh()
        // A clinic-bound profile runs only with the clinic's grant, consent and sharing (S1/S8);
        // otherwise it is paused here, before any capture or network request.
        val clinicEndpoint = settings.apiEndpointUrl.takeIf { profile.target == ExportTarget.API_ENDPOINT }
        if (entitlementRepository.isClinicBound(profile.id, clinicEndpoint) &&
            !entitlementRepository.verifyClinicBoundSend(clinicEndpoint)) {
            // Only the renewal failed: keep the schedule, so a later run renews and catches up.
            if (entitlementRepository.clinicGrantLapsed()) return boundedRetry()
            recordHistory(
                profile = profile,
                dates = dates,
                result = ExportResult(
                    successCount = 0,
                    totalCount = dates.size,
                    failedDateDetails = dates.map { FailedDateDetail(it, ExportFailureReason.ACCESS_DENIED) },
                ),
                failureReason = ExportFailureReason.ACCESS_DENIED,
                warning = "clinic_sharing_required",
                operationId = operationId(profileId, due),
            )
            entryStore.updateForGeneration(profileId, entry.recoveryGeneration) { it.copy(isEnabled = false) }
            return Result.failure()
        }
        val isPurchased = distributionPolicy.fullAccessIncluded ||
            entitlementRepository.verifyExportAccess(profile.target, settings.apiEndpointUrl.takeIf { settings.exportMode == com.healthmd.rawexport.ExportMode.COMPATIBILITY })
        if (!isPurchased) {
            // Scheduled automation is a purchased capability on Android; record and stop.
            recordHistory(
                profile = profile,
                dates = dates,
                result = ExportResult(
                    successCount = 0,
                    totalCount = dates.size,
                    failedDateDetails = dates.map { FailedDateDetail(it, ExportFailureReason.PAYWALL_REQUIRED) },
                ),
                failureReason = ExportFailureReason.PAYWALL_REQUIRED,
                warning = "schedule_unlock_required",
                operationId = operationId(profileId, due),
            )
            showFailureNotification(profile.name)
            return Result.failure()
        }

        val receiverRuntime = ReceiverCoverageRuntime(applicationContext, receiverCredentials, entitlementRepository)
        var receiverLease: ReceiverCoverageRuntime.Lease? = null
        if (receiverConfiguration != null && settings.exportMode == ExportMode.COMPATIBILITY) {
            try {
                val frozenDestination = requireNotNull(due.pendingExport?.receiverDestinationBinding)
                val currentDestination = receiverRuntime.destination(requireNotNull(receiverConfiguration), settings.apiEndpointUrl,
                    profile.settingsSnapshotJson, com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec.decodeScheduled(profile.settingsSnapshotJson).ianaTimeZone)
                check(currentDestination.preflight.destinationBinding == frozenDestination &&
                    currentDestination.fingerprint == due.pendingExport?.receiverDestinationFingerprint)
                val boundary = Instant.ofEpochMilli(due.fireAtMillis).atZone(
                    java.time.ZoneId.of(com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec.decodeScheduled(profile.settingsSnapshotJson).ianaTimeZone)).toLocalDate()
                val completed = dates.filter { it < boundary }
                val planID = due.pendingExport?.receiverPlanId ?: operationId(profileId, due)
                if (completed.isNotEmpty() || receiverRuntime.hasPlan(planID)) {
                    val lease = receiverRuntime.resolve(planID, "profile:$profileId:${entry.recoveryGeneration}:${due.fireAtMillis}",
                        receiverConfiguration, settings.apiEndpointUrl, profile.settingsSnapshotJson,
                        com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec.decodeScheduled(profile.settingsSnapshotJson).ianaTimeZone,
                        completed, refreshSlotMillis != null, Instant.ofEpochMilli(nowMillis), expectedBinding = frozenDestination,
                        precomputed = currentDestination,
                        query = { request -> ScheduledExportCancellationCoordinator.run(id) {
                            com.healthmd.data.receivercoverage.ReceiverCoverageHTTPClient.shared.query(request)
                        } },
                        authorized = {
                            entryStore.entry(profileId)?.let { it.isEnabled && it.recoveryGeneration == entry.recoveryGeneration } == true
                        })
                    receiverLease = lease
                    dates = receiverSelectedDates(due, lease.plan.residual.map(LocalDate::parse),
                        LocalDate.parse(lease.plan.today), boundary)
                    due = due.copy(exportDates = dates)
                    if (dates.isEmpty()) {
                        entryStore.recordSuccess(profileId, due.fireAtMillis.takeIf { hasCompletedDayWork }, due.pendingExport?.id, entry.recoveryGeneration)
                        if (startedFromResidual) {
                            finishedResidual = FinishedResidual(entry.recoveryGeneration, isResolved = true)
                        }
                        return Result.success()
                    }
                }
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                kotlin.coroutines.coroutineContext.ensureActive()
                return Result.success() // Original atomic admission/plan remains pending; no upload.
            } catch (_: Exception) { return boundedRetry() }
        }

        val acceptedPending = due.pendingExport
        val storedFolderReady = if (profile.target == ExportTarget.DEVICE_FOLDER && acceptedPending?.durableOperationId != null) {
            folderAdoption.withProfileFolder(profile) {
                exportRepository.hasResumableDurableScheduledFolderOperation(acceptedPending.durableOperationId,
                    dates, settings, profile.settingsSnapshotJson)
            }
        } else false
        val hasBackgroundRead = if (storedFolderReady ||
            (profile.target == ExportTarget.API_ENDPOINT && acceptedPending?.durableOperationId != null)) true else runCatchingCancellable {
            healthRepository.forCaptureOperation(settings).hasBackgroundReadPermission()
        }.getOrDefault(false)
        if (!hasBackgroundRead) {
            recordHistory(
                profile = profile,
                dates = dates,
                result = ExportResult(
                    successCount = 0,
                    totalCount = dates.size,
                    failedDateDetails = dates.map {
                        FailedDateDetail(it, ExportFailureReason.BACKGROUND_PERMISSION_DENIED)
                    },
                ),
                failureReason = ExportFailureReason.BACKGROUND_PERMISSION_DENIED,
                warning = "background_read_denied",
                operationId = operationId(profileId, due),
            )
            showFailureNotification(profile.name)
            return Result.failure()
        }

        val logicalOperationId = operationId(profileId, due)
        val target = profile.target
        val snapshotJson = profile.settingsSnapshotJson
        val pendingOperationId = due.pendingExport?.durableOperationId
        val durableOperationId = pendingOperationId ?: when (target) {
            ExportTarget.DEVICE_FOLDER -> "profile-folder-${due.pendingExport?.id ?: logicalOperationId}"
            ExportTarget.API_ENDPOINT -> "profile-api-${due.pendingExport?.id ?: logicalOperationId}"
            ExportTarget.GOOGLE_DRIVE -> "profile-drive-${due.pendingExport?.id ?: logicalOperationId}"
            ExportTarget.AGENT_DATA_GATEWAY -> "profile-gateway-${due.pendingExport?.id ?: logicalOperationId}"
        }
        // Durable folder journals require a non-legacy engine pin (mirrors ExportWorker's
        // gating); legacy-pin profiles use the plain non-durable export path instead.
        val enginePin = settings.executionEnginePin
        val useDurableFolder =
            target == ExportTarget.DEVICE_FOLDER &&
                enginePin != null &&
                com.healthmd.domain.exportengine.AndroidDailyAggregateExportPlanner
                    .supportsNonLegacy(settings.copy(exportTarget = ExportTarget.DEVICE_FOLDER))
        // Permission/entitlement checks can suspend while recovery is discarded or disabled.
        val latestEntry = entryStore.entry(profileId)
        if (latestEntry?.isEnabled != true || latestEntry.recoveryGeneration != entry.recoveryGeneration) {
            return Result.success()
        }
        val result = try {
            ScheduledExportCancellationCoordinator.run(id) {
                val exportProgress = ScheduledExportProgressNotification.updater(applicationContext, id)
                if (settings.exportMode == ExportMode.RAW_SNAPSHOT) {
                    val runRaw: suspend () -> ExportResult = {
                        if (target == ExportTarget.GOOGLE_DRIVE) {
                            rawSnapshotExportRunner.exportRange(
                                startDate = dates.first(), endDate = dates.last(), settings = settings,
                                target = target, googleDriveDestinationId = profile.destinationId,
                                googleDriveProfileId = profile.id, googleDriveOperationId = durableOperationId,
                            )
                        } else {
                            // Preserve the existing owner-date retry grouping for local/API raw exports.
                            exportRawDates(dates, settings, target)
                        }
                    }
                    if (target == ExportTarget.DEVICE_FOLDER) folderAdoption.withProfileFolder(profile) { runRaw() }
                    else runRaw()
                } else when (target) {
                    ExportTarget.DEVICE_FOLDER ->
                        // Per-profile folder: adopt the profile's binding around the run (the live
                        // folder URI is process-global plumbing; see ProfileFolderAdoptionScope).
                        folderAdoption.withProfileFolder(profile) {
                            if (settings.exportMode == ExportMode.RAW_SNAPSHOT) {
                                exportRawDates(dates, settings, target)
                            } else if (useDurableFolder) {
                                ExportOrchestrator(healthRepository, exportRepository, rawSnapshotExportRunner)
                                    .exportDatesDurably(
                                        dates = dates,
                                        settings = settings,
                                        durableFolderOperationId = durableOperationId,
                                        durableSettingsSnapshotJson = snapshotJson,
                                        onProgress = exportProgress,
                                        requireExistingJournal = shouldRequireExistingProfileFolderJournal(
                                            pendingOperationId = pendingOperationId,
                                            isPendingResidual = due.pendingExport != null,
                                            runAttemptCount = runAttemptCount,
                                        ),
                                    )
                            } else {
                                ExportOrchestrator(healthRepository, exportRepository, rawSnapshotExportRunner)
                                    .exportDates(dates, settings, onProgress = exportProgress)
                            }.copy(target = ExportTarget.DEVICE_FOLDER)
                        }

                    ExportTarget.API_ENDPOINT ->
                        if (settings.exportMode == ExportMode.RAW_SNAPSHOT) {
                            // Raw artifacts are not healthmd.api_export compatibility envelopes;
                            // never resume a compatibility journal left by the old profile worker.
                            exportRawDates(dates, settings, target)
                        } else {
                            apiEndpointExportRunner.exportDates(
                                dates = dates,
                                settings = settings.copy(exportTarget = ExportTarget.API_ENDPOINT),
                                onProgress = exportProgress,
                                expectedDestinationFingerprint = receiverLease?.fingerprint ?: due.pendingExport?.receiverDestinationFingerprint,
                                durableOperationId = durableOperationId,
                                durableSettingsSnapshotJson = snapshotJson,
                                requireExistingDurableOperation = pendingOperationId != null,
                            )
                        }
                    ExportTarget.GOOGLE_DRIVE -> profile.destinationId?.let { destinationId ->
                        googleDriveExportOrchestrator.exportDates(
                            dates = dates, settings = settings.copy(exportTarget = ExportTarget.GOOGLE_DRIVE),
                            destinationId = destinationId, profileId = profile.id, source = "scheduled",
                            operationId = durableOperationId, settingsSnapshotJson = snapshotJson,
                        )
                    } ?: ExportResult(0, dates.size,
                        dates.map { FailedDateDetail(it, ExportFailureReason.NO_FOLDER_SELECTED) },
                        target = ExportTarget.GOOGLE_DRIVE)

                    ExportTarget.AGENT_DATA_GATEWAY ->
                        agentDataGatewayExportRunner.exportDates(
                            dates = dates,
                            settings = settings.copy(exportTarget = ExportTarget.AGENT_DATA_GATEWAY),
                            onProgress = exportProgress,
                        )
                }
            }
        } catch (_: kotlinx.coroutines.CancellationException) {
            // The notification action cancels only the exporter child. A parent WorkManager
            // cancellation still propagates for explicit schedule disable/replacement.
            kotlin.coroutines.coroutineContext.ensureActive()
            ExportResult(
                successCount = 0,
                totalCount = dates.size,
                wasCancelled = true,
                target = target,
                exportMode = settings.exportMode,
                remainingDates = dates.toSet(),
                retryDriveOperationIds = if (target == ExportTarget.GOOGLE_DRIVE) {
                    dates.associateWith { durableOperationId }
                } else emptyMap(),
            )
        } catch (error: Exception) {
            Timber.e(error, "Profile scheduled export failed profileId=%s", profileId)
            ExportResult(
                successCount = 0,
                totalCount = dates.size,
                failedDateDetails = dates.map { FailedDateDetail(it, ExportFailureReason.UNKNOWN) },
                target = target,
                exportMode = settings.exportMode,
            )
        }

        kotlin.coroutines.coroutineContext.ensureActive()
        if (entryStore.entry(profileId)?.recoveryGeneration != entry.recoveryGeneration) {
            return Result.success()
        }
        if (receiverLease != null) {
            // The upload already happened: always finish the bookkeeping below. A failed
            // acknowledgement leaves a larger residual, which only causes a conservative re-export.
            try {
                val remaining = cancellationRemainingDates(dates, target, settings.exportMode, result)
                // An Include Today run day can sit outside the plan, which rejects unknown dates.
                receiverRuntime.acknowledge(receiverLease,
                    dates.filterNot { it in remaining }.filter { it.toString() in receiverLease.plan.selected })
            } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (_: Exception) { Timber.w("Receiver plan acknowledgement failed; residual kept for re-export") }
        }
        if (result.wasCancelled) {
            val remainingDates = cancellationRemainingDates(dates, target, settings.exportMode, result)
            val replacements = if (hasCompletedDayWork) {
                residualPendingExports(
                    profile = profile,
                    due = due,
                    remainingDates = remainingDates,
                    result = result,
                )
            } else {
                // Refresh-only cancellations keep no residual: the slot is still unsatisfied, so
                // the next refresh slot (or tomorrow's completed-day run) retries naturally.
                emptyList()
            }
            val cancellationPersisted = entryStore.recordCancellation(
                profileId = profileId,
                fireAtMillis = due.fireAtMillis.takeIf { hasCompletedDayWork },
                attemptedPendingID = due.pendingExport?.id,
                replacements = replacements,
                expectedRecoveryGeneration = entry.recoveryGeneration,
            )
            if (!cancellationPersisted) {
                if (entryStore.entry(profileId)?.recoveryGeneration != entry.recoveryGeneration) {
                    return Result.success()
                }
                Timber.e(
                    "Profile cancellation residual checkpoint failed profileId=%s operationId=%s",
                    profileId,
                    durableOperationId,
                )
                return Result.retry()
            }
            if (refreshSlotMillis != null && refreshDate != null && refreshDate !in remainingDates) {
                // Cancellation preserved exact unresolved dates; today's file already written
                // before the stop satisfies its slot and must not re-run at the next one.
                entryStore.recordRefreshSuccess(profileId, refreshSlotMillis, entry.recoveryGeneration)
            }
            if (result.successCount > 0) {
                recordHistory(
                    profile = profile,
                    dates = dates,
                    result = result.forCancelledHistory(remainingDates),
                    failureReason = null,
                    warning = "Export cancelled; ${remainingDates.size} date(s) remain pending",
                    operationId = durableOperationId,
                )
            }
            return Result.success()
        }

        val historyRecorded = recordHistory(
            profile = profile,
            dates = dates,
            result = result,
            failureReason = result.primaryFailureReason,
            warning = result.warningSummary(),
            operationId = durableOperationId,
        )

        if (result.isFullSuccess) {
            entryStore.recordSuccess(
                profileId = profileId,
                fireAtMillis = due.fireAtMillis.takeIf { hasCompletedDayWork },
                completedPendingID = due.pendingExport?.id,
                expectedRecoveryGeneration = entry.recoveryGeneration,
            )
            commitIncrementalState(profileId, due)
            if (historyRecorded && target == ExportTarget.GOOGLE_DRIVE) {
                result.retryDriveOperationIds.values.toSet().forEach {
                    googleDriveExportOrchestrator.acknowledgeAfterHistory(it)
                }
            }
            settingsRepository.countScheduledReviewSuccess(result, distributionPolicy)
            if (startedFromResidual) finishedResidual = FinishedResidual(entry.recoveryGeneration, isResolved = true)
        }
        val failedDates = result.failedDateDetails.filter { it.needsRetry }.mapTo(hashSetOf()) { it.date }
        val refreshSucceeded = if (settings.exportMode == ExportMode.RAW_SNAPSHOT) {
            // Raw counts are provider artifacts, not successful owner dates. A partial provider
            // result cannot satisfy today's slot just because it reported only the range start.
            result.isFullSuccess
        } else {
            refreshDate !in failedDates
        }
        if (refreshSlotMillis != null && refreshDate != null && refreshSucceeded) {
            entryStore.recordRefreshSuccess(profileId, refreshSlotMillis, entry.recoveryGeneration)
        }

        if (!result.isFullSuccess) {
            val remainingDates = cancellationRemainingDates(dates, target, settings.exportMode, result)
            val replacements = if (hasCompletedDayWork || due.pendingExport?.refreshSlotMillis != null) {
                residualPendingExports(
                    profile = profile,
                    due = due,
                    remainingDates = remainingDates,
                    result = result,
                    fallbackDurableOperationId = durableOperationId.takeUnless {
                        settings.exportMode == ExportMode.RAW_SNAPSHOT
                    },
                )
            } else {
                emptyList()
            }
            val retryPersisted = entryStore.recordRetry(
                profileId = profileId,
                fireAtMillis = due.fireAtMillis.takeIf { hasCompletedDayWork },
                attemptedPendingID = due.pendingExport?.id,
                replacements = replacements,
                expectedRecoveryGeneration = entry.recoveryGeneration,
            )
            if (!retryPersisted) {
                if (entryStore.entry(profileId)?.recoveryGeneration != entry.recoveryGeneration) {
                    return Result.success()
                }
                Timber.e(
                    "Profile retry checkpoint failed profileId=%s operationId=%s",
                    profileId,
                    durableOperationId,
                )
                return Result.retry()
            }
            if (startedFromResidual) {
                finishedResidual = FinishedResidual(entry.recoveryGeneration, isResolved = remainingDates.isEmpty())
            }
            // Every remaining day is finished (skipped daily notes), so nothing is exported again for them.
            if (remainingDates.isEmpty()) commitIncrementalState(profileId, due)
            // A clinic that is only sent lab results, and there are none: nothing went wrong.
            if (result.primaryFailureReason == ExportFailureReason.LAB_RESULTS_NONE) return Result.success()
            showFailureNotification(profile.name)
            // Skipped daily notes, or lab results the next send carries anyway: nothing to repeat.
            if (remainingDates.isEmpty()) return Result.failure()
            if (result.requiresGoogleDriveReauthorization()) {
                result.retryDriveOperationIds.values.firstOrNull()?.let { operationId ->
                    GoogleDriveRecoveryWorker.enqueue(applicationContext, operationId)
                }
                return Result.failure()
            }
            // Reconciliation already arms the next ordinary slot. Raw refresh-only failures
            // must not back off into another capture of this same slot or claim it succeeded.
            if (!hasCompletedDayWork && settings.exportMode == ExportMode.RAW_SNAPSHOT) {
                return Result.success()
            }
            return if (runAttemptCount < MAX_WORKER_ATTEMPTS) Result.retry() else Result.failure()
        }
        return Result.success()
    }

    /** Receiver failures share the attempt cap; reconcile re-arms the next slot either way. */
    private fun boundedRetry(): Result =
        if (runAttemptCount < MAX_WORKER_ATTEMPTS) Result.retry() else Result.failure()

    private fun ExportResult.requiresGoogleDriveReauthorization(): Boolean =
        target == ExportTarget.GOOGLE_DRIVE && failedDateDetails.any {
            it.errorDetails == GoogleDriveErrorId.REAUTHORIZATION_REQUIRED.serialId
        }
    /** Raw providers accept ranges, but recovery and delayed refreshes can request separated days. */
    private suspend fun exportRawDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        target: ExportTarget,
    ): ExportResult {
        val ranges = mutableListOf<Pair<LocalDate, LocalDate>>()
        for (date in dates.distinct().sorted()) {
            val previous = ranges.lastOrNull()
            if (previous != null && date == previous.second.plusDays(1)) {
                ranges[ranges.lastIndex] = previous.first to date
            } else {
                ranges += date to date
            }
        }
        val results = mutableListOf<ExportResult>()
        for ((start, end) in ranges) {
            kotlin.coroutines.coroutineContext.ensureActive()
            val result = rawSnapshotExportRunner.exportRange(start, end, settings, target)
            results += result
            if (result.wasCancelled) break
        }
        return RawSnapshotExportRunner.aggregateProviderResults(results, target)
    }

    private fun ExportResult.warningSummary(): String? = when {
        isPartialSuccess && failedDateDetails.isNotEmpty() && failedDateDetails.none { it.needsRetry } ->
            primaryFailureReason?.name
        isPartialSuccess -> "${failedDateDetails.count { it.needsRetry }} failed date(s) pending retry"
        isFailure -> primaryFailureReason?.name
        else -> null
    }

    /** False for an occurrence that only refreshes today's file. */
    private fun hasCompletedDays(due: ScheduledProfileEntry.DueOccurrence): Boolean =
        due.refreshSlotMillis == null || due.fireAtMillis != due.refreshSlotMillis || due.exportDates.size > 1

    /** Days this occurrence left pending must be written before its changes count as exported. */
    private suspend fun commitIncrementalState(profileId: String, due: ScheduledProfileEntry.DueOccurrence) {
        if (entryStore.entry(profileId)?.pendingExports.orEmpty().none { it.fireAtMillis == due.fireAtMillis }) {
            incrementalExport.commit(profileId, operationId(profileId, due))
        }
    }

    private fun operationId(
        profileId: String,
        due: ScheduledProfileEntry.DueOccurrence,
    ): String = "$profileId-${due.fireAtMillis}" +
        if (due.entry.recoveryGeneration == 0L) "" else "-g${due.entry.recoveryGeneration}"

    private fun ScheduledProfilePendingExport.asFrozenProfile(
        current: ExportProfile,
    ): ExportProfile = current.copy(
        name = profileName,
        settingsSnapshotJson = settingsSnapshotJson,
        target = target,
        apiEndpointUrl = apiEndpointUrl,
        agentDataGatewayUrl = agentDataGatewayUrl,
        folderUri = folderUri,
        folderDisplayName = folderDisplayName,
        destinationId = destinationId,
    )

    private fun cancellationRemainingDates(
        attemptedDates: List<LocalDate>,
        target: ExportTarget,
        exportMode: ExportMode,
        result: ExportResult,
    ): Set<LocalDate> {
        // One raw action spans the entire range for every selected provider. Provider success
        // counts never identify which dates succeeded, even when they outnumber the dates.
        if (exportMode == ExportMode.RAW_SNAPSHOT) return attemptedDates.toSet()
        val finished = result.failedDateDetails.finishedDates()
        val explicit = (
            result.remainingDates +
                result.retryOperationIds.keys +
                result.retryFolderOperationIds.keys +
                result.retryDriveOperationIds.keys.filter { date ->
                    result.successCount == 0 || result.failedDateDetails.any { it.date == date }
                } +
                result.freshCaptureRetryDates
            ).filterTo(linkedSetOf()) { it in attemptedDates && it !in finished }
        if (explicit.isNotEmpty() || result.successCount >= result.totalCount) return explicit
        if (result.successCount == 0 || target == ExportTarget.API_ENDPOINT) {
            return attemptedDates.toSet() - finished
        }
        val failedDates = result.failedDateDetails.mapTo(linkedSetOf()) { it.date }
        val processedCount = (result.successCount + failedDates.size).coerceAtMost(attemptedDates.size)
        val successfulDates = attemptedDates.take(processedCount).filterNotTo(linkedSetOf()) {
            it in failedDates
        }
        return attemptedDates.filterNotTo(linkedSetOf()) { it in successfulDates || it in finished }
    }

    private fun residualPendingExports(
        profile: ExportProfile,
        due: ScheduledProfileEntry.DueOccurrence,
        remainingDates: Set<LocalDate>,
        result: ExportResult,
        fallbackDurableOperationId: String? = null,
    ): List<ScheduledProfilePendingExport> {
        val operationByDate = result.retryOperationIds + result.retryFolderOperationIds + result.retryDriveOperationIds
        val refreshZone = if (due.pendingExport?.refreshSlotMillis != null)
            requireNotNull(com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec.decodeScheduledOrNull(
                profile.settingsSnapshotJson)?.sleepCaptureContext).zoneId else due.entry.zone
        val refreshDate = due.refreshSlotMillis?.let {
            Instant.ofEpochMilli(it).atZone(refreshZone).toLocalDate()
        }
        // Raw refresh failures retry on the next slot, not through a compatibility journal.
        // Keep compatibility journal date groups unchanged; their exact batch plan is durable.
        val recoveryDates = if (result.exportMode == ExportMode.RAW_SNAPSHOT) {
            remainingDates.filterNot { it == refreshDate }
        } else {
            remainingDates.toList()
        }
        val groups = recoveryDates.sorted().groupBy { date ->
            if (date in result.freshCaptureRetryDates) {
                null
            } else {
                operationByDate[date] ?: fallbackDurableOperationId
            }
        }
        return groups.entries.map { (operationID, dates) ->
            val stableID = buildString {
                append("healthmd-profile-cancel-v1\n")
                append(due.pendingExport?.id ?: operationId(profile.id, due)).append('\n')
                append(profile.target.name).append('\n')
                append(operationID ?: "fresh").append('\n')
                dates.forEach { append(it).append('\n') }
            }
            ScheduledProfilePendingExport(
                id = UUID.nameUUIDFromBytes(stableID.toByteArray(StandardCharsets.UTF_8)).toString(),
                ownerEpochDays = dates.map(LocalDate::toEpochDay),
                fireAtMillis = due.fireAtMillis,
                settingsSnapshotJson = profile.settingsSnapshotJson,
                target = profile.target,
                profileName = profile.name,
                apiEndpointUrl = profile.apiEndpointUrl,
                agentDataGatewayUrl = profile.agentDataGatewayUrl,
                folderUri = profile.folderUri,
                folderDisplayName = profile.folderDisplayName,
                durableOperationId = operationID,
                destinationId = profile.destinationId,
                receiverCoverageJson = due.pendingExport?.receiverCoverageJson,
                receiverPlanId = due.pendingExport?.receiverPlanId,
                receiverDestinationBinding = due.pendingExport?.receiverDestinationBinding,
                receiverDestinationFingerprint = due.pendingExport?.receiverDestinationFingerprint,
                refreshSlotMillis = due.refreshSlotMillis?.takeIf { refreshDate in dates },
                includesFireDay = due.includesFireDay,
            )
        }
    }

    private suspend fun recordHistory(
        profile: ExportProfile,
        dates: List<java.time.LocalDate>,
        result: ExportResult,
        failureReason: ExportFailureReason?,
        warning: String?,
        operationId: String,
    ): Boolean {
        if (dates.isEmpty()) return false
        return runCatchingCancellable {
            exportHistoryRepository.insertEntry(
                ExportHistoryEntry(
                    timestamp = System.currentTimeMillis(),
                    source = ExportSource.SCHEDULED,
                    dateRangeStart = dates.first(),
                    dateRangeEnd = dates.last(),
                    successCount = result.successCount,
                    totalCount = result.totalCount,
                    failureReason = failureReason,
                    failedDateDetails = result.failedDateDetails,
                    target = profile.target,
                    targetLabel = result.historyTargetLabel(scheduledProfileHistoryTargetLabel(profile)),
                    fileCount = result.artifactCount,
                    warningSummary = warning,
                    exportMode = result.exportMode,
                    reconciliationKey = "profile-$operationId",
                    profileName = profile.name,
                    driveOperationId = result.retryDriveOperationIds.values.firstOrNull(),
                ),
            )
            true
        }.onFailure { Timber.e(it, "Could not record profile export history") }
            .getOrDefault(false)
    }

    private fun showFailureNotification(profileName: String) {
        runCatching {
            val manager = applicationContext.getSystemService(NotificationManager::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                manager.createNotificationChannel(
                    NotificationChannel(
                        HealthMdApplication.EXPORT_CHANNEL_ID,
                        applicationContext.getString(R.string.export_progress_title),
                        NotificationManager.IMPORTANCE_DEFAULT,
                    ),
                )
            }
            val openAppIntent = Intent(applicationContext, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(MainActivity.EXTRA_START_ROUTE, NavDestination.SCHEDULE.route)
            }
            val contentIntent = PendingIntent.getActivity(
                applicationContext,
                NOTIFICATION_REQUEST_CODE,
                openAppIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notification = NotificationCompat.Builder(
                applicationContext,
                HealthMdApplication.EXPORT_CHANNEL_ID,
            )
                .setSmallIcon(android.R.drawable.ic_menu_save)
                .setContentTitle(
                    applicationContext.getString(R.string.export_notification_title_failed),
                )
                .setContentText(profileName)
                .setAutoCancel(true)
                .setContentIntent(contentIntent)
                .build()
            manager.notify(NOTIFICATION_REQUEST_CODE, notification)
            Diagnostics.record(DiagnosticEventID.NOTIFICATION_REQUESTED, mapOf(DiagnosticField.OPERATION_ID to DiagnosticValue.Text(id.toString())))
        }.onFailure { error ->
            Diagnostics.record(
                DiagnosticEventID.NOTIFICATION_FAILED,
                Diagnostics.errorFields(error) + (DiagnosticField.OPERATION_ID to DiagnosticValue.Text(id.toString())),
            )
        }
    }

    companion object {
        const val INPUT_PROFILE_ID = "profile_id"
        const val INPUT_RECOVERY_GENERATION = "recovery_generation"
        /** Residual groups frozen at or before this time already failed in this chain of runs. */
        const val INPUT_DEFERRED_THROUGH = "deferred_through"
        const val OUTPUT_PROFILE_ERROR = "profile_error"
        const val PROFILE_REBIND_REQUIRED = "profile_rebind_required"
        const val MAX_WORKER_ATTEMPTS = 3
        private const val NOTIFICATION_REQUEST_CODE = 6_100
    }
}
