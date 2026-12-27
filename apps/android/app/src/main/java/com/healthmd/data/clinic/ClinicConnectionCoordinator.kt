package com.healthmd.data.clinic

import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import com.healthmd.data.billing.ClinicSponsorshipManager
import com.healthmd.data.billing.ClinicSponsorshipStatus
import com.healthmd.data.clinicsync.ClinicSyncNotifier
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.billing.ClinicDataType
import com.healthmd.domain.billing.ClinicPolicyMetrics
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportProfileRules
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.rawexport.ExportMode
import com.healthmd.testing.TestMode
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import timber.log.Timber

/** Contract "Data types", Android column: the Health Connect read permissions per type. */
object ClinicHealthPermissions {
    fun forType(type: ClinicDataType): Set<String> = when (type) {
        ClinicDataType.SLEEP -> setOf(HealthPermission.getReadPermission(SleepSessionRecord::class))
        ClinicDataType.HEART_RATE -> setOf(
            HealthPermission.getReadPermission(HeartRateRecord::class),
            HealthPermission.getReadPermission(RestingHeartRateRecord::class),
        )
        ClinicDataType.HEART_RATE_VARIABILITY -> setOf(HealthPermission.getReadPermission(HeartRateVariabilityRmssdRecord::class))
        ClinicDataType.STEPS -> setOf(HealthPermission.getReadPermission(StepsRecord::class))
        ClinicDataType.WORKOUTS -> setOf(HealthPermission.getReadPermission(ExerciseSessionRecord::class))
        ClinicDataType.BODY_MASS -> setOf(HealthPermission.getReadPermission(WeightRecord::class))
    }

    /** Only the policy's types; background read too, because the daily send runs in the background. */
    fun forTypes(types: Collection<ClinicDataType>, backgroundRead: Boolean): Set<String> =
        types.flatMapTo(linkedSetOf(), ::forType) +
            if (backgroundRead) setOf(HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND) else emptySet()
}

/**
 * Keeps the one managed clinic export profile in step with the verified policy (daily-connection
 * contract, "What the phone does"):
 *
 * - agreeing records sharing consent, then creates the profile: API endpoint = the grant's
 *   endpoint, the policy's data (minus types the patient turned off, when allowed), daily at the
 *   policy's (or the patient's) time;
 * - every status change re-derives the profile from the policy, so an edit elsewhere can never add
 *   a type or move the endpoint;
 * - sharing off pauses it; no verified policy pauses it ("the clinic must update its setup");
 * - a membership whose grant is no longer active (expired, offline) pauses it and clears its
 *   clinic endpoint until a refresh renews the grant (fix spec S2);
 * - disconnecting or the clinic ending access removes it; if it cannot be removed (the only
 *   profile), it is paused and its clinic endpoint cleared. Local files and history stay.
 *
 * This runs from the status flow in [start], so it also works in a background launch; the
 * refresh doorbell follows the same status in HealthMdApplication.
 */
@Singleton
class ClinicConnectionCoordinator @Inject constructor(
    private val manager: ClinicSponsorshipManager,
    private val profiles: ExportProfileRepository,
    private val snapshots: ScheduledProfileSnapshotFactory,
    private val entries: ScheduledProfileEntryStore,
    private val scheduler: ScheduledProfileScheduler,
    private val notifier: ClinicSyncNotifier,
    private val history: ExportHistoryRepository,
) {
    private val mutex = Mutex()

    fun start(scope: CoroutineScope) {
        scope.launch {
            manager.status.collect { status ->
                runCatching { reconcile(status) }.onFailure { Timber.w("Clinic profile reconcile failed: %s", it.javaClass.simpleName) }
            }
        }
    }

    /**
     * Agree: record consent bound to the current grant and policy, then create the managed
     * profile. [reviewed] is the policy the patient saw; a different applied policy is refused
     * with [com.healthmd.domain.billing.ClinicPolicyChangedException] and records nothing (S5).
     */
    suspend fun agree(reviewed: com.healthmd.domain.billing.ClinicPolicy? = null) {
        manager.setSharingAuthorized(true, reviewed?.digest)
        reconcile(manager.status.value)
    }

    /** The last successful send to the clinic, from export history. */
    val lastSent: Flow<Long?> = combine(manager.status, history.getAllEntries()) { status, all ->
        val id = status.managedProfileId ?: return@combine null
        val profile = profiles.profileById(id) ?: return@combine null
        // Only sends of this connection: an earlier membership's profile may have had the same name.
        all.filter {
            it.target == ExportTarget.API_ENDPOINT && it.profileName == profile.name && it.successCount > 0 &&
                it.timestamp >= profile.createdAtEpochMillis
        }
            .maxOfOrNull { it.timestamp }
    }

    /** When the patient agreed: the managed profile is created then (cloud report `joined_on`). */
    val joinedAt: Flow<Long?> = manager.status.map { status ->
        status.managedProfileId?.let { profiles.profileById(it) }?.createdAtEpochMillis
    }

    @Suppress("UNUSED_PARAMETER")
    suspend fun reconcile(trigger: ClinicSponsorshipStatus = manager.status.value) = mutex.withLock {
        // Read the status inside the lock: a status captured before waiting would miss a managed
        // profile another reconcile just created, and create a second one.
        val status = manager.status.value
        if (!status.configured || status.storageUnavailable) return@withLock
        val managedId = status.managedProfileId
        val policy = status.policy
        val endpoint = status.endpoint
        when {
            !status.active && !status.enrollmentPending && !status.hasMembership -> if (managedId != null) {
                remove(managedId)
                status.ended?.let { notifier.postEnded(it.clinicName) }
            }
            // A membership without an active grant (expired, refresh not yet answered): stop
            // sending at once; a renewed grant re-derives the endpoint and schedule (S2).
            !status.active && status.hasMembership -> if (managedId != null) pauseAndDetach(managedId)
            status.active && policy != null && endpoint != null -> {
                val types = status.effectiveTypes
                val metricIds = ClinicPolicyMetrics.metricIds(types)
                var profile = managedId?.let { profiles.profileById(it) }
                if (profile == null) {
                    if (!status.sharingAuthorized) return@withLock
                    profile = profiles.add(status.clinicName ?: "Clinic", snapshot(endpoint, metricIds),
                        ExportTarget.API_ENDPOINT, apiEndpointUrl = endpoint)
                    manager.setManagedProfileId(profile.id)
                } else {
                    val stored = ExportProfileRules.decodeSnapshot(profile)?.metricSelection?.enabledMetrics
                    if (profile.apiEndpointUrl != endpoint || profile.target != ExportTarget.API_ENDPOINT || stored != metricIds) {
                        profiles.updateProfile(profile.id, snapshot(endpoint, metricIds), ExportTarget.API_ENDPOINT, endpoint)
                    }
                }
                val sendAt = requireNotNull(status.effectiveSendAt)
                schedule(profile.id, enabled = status.sharingAuthorized,
                    hour = sendAt.substring(0, 2).toInt(), minute = sendAt.substring(3, 5).toInt())
            }
            // Active without a verified policy: pause; never fall back to a patient-built profile.
            status.active && managedId != null -> entries.entry(managedId)?.takeIf { it.isEnabled }?.let {
                schedule(managedId, enabled = false, hour = it.hour, minute = it.minute)
            }
        }
    }

    private suspend fun snapshot(endpoint: String, metricIds: Set<String>): String {
        val settings = ExportSettings().copy(
            exportTarget = ExportTarget.API_ENDPOINT, scheduledExportTarget = ExportTarget.API_ENDPOINT,
            apiEndpointUrl = endpoint, exportMode = ExportMode.COMPATIBILITY,
            exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            metricSelection = MetricSelectionState(enabledMetrics = metricIds),
            // Same scope a send is limited to (S4): no metadata, tracking or detail extras.
            includeMetadata = false,
        )
        return snapshots.captureFromCurrent(settings, ExportTarget.API_ENDPOINT, endpoint)
    }

    /** Pause the managed profile, cancel its alarms and work, and drop its clinic endpoint. */
    private suspend fun pauseAndDetach(profileId: String) {
        entries.entry(profileId)?.let { entry ->
            if (entry.isEnabled) schedule(profileId, enabled = false, hour = entry.hour, minute = entry.minute)
        }
        if (profiles.profileById(profileId)?.apiEndpointUrl != null) profiles.clearApiEndpoint(profileId)
    }

    private suspend fun schedule(profileId: String, enabled: Boolean, hour: Int, minute: Int) {
        val existing = entries.entry(profileId)
        if (existing != null && existing.isEnabled == enabled && existing.hour == hour && existing.minute == minute) return
        val zone = ZoneId.systemDefault().id
        val entry = existing?.copy(isEnabled = enabled, hour = hour, minute = minute)
            ?: ScheduledProfileEntry(profileId = profileId, isEnabled = enabled,
                anchorEpochDay = LocalDate.now().toEpochDay(), hour = hour, minute = minute, zoneId = zone)
        entries.upsert(entry)
        // A UI test launch arms no alarms (TestMode); the entry is still stored and shown.
        if (!TestMode.isActive) scheduler.reconcileEntry(profileId)
    }

    private suspend fun remove(profileId: String) {
        if (TestMode.isActive) entries.delete(profileId) else scheduler.removeEntry(profileId)
        if (profiles.profileById(profileId) != null && !profiles.delete(profileId)) {
            // The only profile cannot be deleted: it stays, paused, with no clinic endpoint (S2).
            profiles.clearApiEndpoint(profileId)
            Timber.w("Managed clinic profile could not be deleted; its schedule and clinic endpoint are removed")
        }
        manager.setManagedProfileId(null)
    }
}
