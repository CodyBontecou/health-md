package com.healthmd.data.scheduler

import android.content.Context
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.receivercoverage.ReceiverCoverageHTTPClient
import com.healthmd.data.receivercoverage.ReceiverCoverageOutcome
import com.healthmd.data.receivercoverage.ReceiverCoverageRequest
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.repository.EntitlementRepository
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** Keeps the credential, receiver query and lease with their established native runtime. */
internal class AndroidScheduledProfileReceiverCoverage(
    private val context: Context,
    private val credentials: APIExportCredentialStore,
    private val entitlements: EntitlementRepository,
    private val query: suspend (ReceiverCoverageRequest) -> ReceiverCoverageOutcome =
        { ReceiverCoverageHTTPClient.shared.query(it) },
) : ScheduledProfileReceiverCoverage {
    override fun readConfiguration(profileId: String): String? =
        ReceiverCoverageRuntime.configuration(context, profileId)

    override suspend fun prepareBinding(
        configurationJson: String,
        endpoint: String,
        settingsSnapshotJson: String,
        ianaTimeZone: String,
    ): ScheduledProfileReceiverBinding? = try {
        val destination = ReceiverCoverageRuntime(context, credentials, entitlements).destination(
            configurationJson, endpoint, settingsSnapshotJson, ianaTimeZone,
        )
        ScheduledProfileReceiverBinding(destination.preflight.destinationBinding, destination.fingerprint)
    } catch (_: ReceiverCoverageRuntime.SelectionUnavailable) {
        null
    }

    override suspend fun openAdmitted(
        occurrence: ScheduledProfileReceiverOccurrence,
        authorized: suspend () -> Boolean,
    ): ScheduledProfileReceiverLease? {
        val runtime = ReceiverCoverageRuntime(context, credentials, entitlements)
        val zone = AndroidExportSettingsSnapshotCodec.decodeScheduled(occurrence.settingsSnapshotJson).ianaTimeZone
        val destination = runtime.destination(
            occurrence.configurationJson, occurrence.endpoint, occurrence.settingsSnapshotJson, zone,
        )
        check(destination.preflight.destinationBinding == occurrence.expectedBinding &&
            destination.fingerprint == occurrence.expectedFingerprint)
        val boundary = Instant.ofEpochMilli(occurrence.fireAtMillis).atZone(ZoneId.of(zone)).toLocalDate()
        val completed = occurrence.ownerDates.filter { it < boundary }
        if (completed.isEmpty() && !runtime.hasPlan(occurrence.planId)) return null
        val authority = "profile:${occurrence.profileId}:${occurrence.recoveryGeneration}:${occurrence.fireAtMillis}"
        val lease = runtime.resolve(
            occurrence.planId, authority, occurrence.configurationJson, occurrence.endpoint,
            occurrence.settingsSnapshotJson, zone, completed, occurrence.hasRefreshSlot,
            Instant.ofEpochMilli(occurrence.nowMillis), expectedBinding = occurrence.expectedBinding,
            precomputed = destination,
            query = { request -> ScheduledExportCancellationCoordinator.run(occurrence.workId) { query(request) } },
            authorized = authorized,
        )
        return NativeLease(runtime, lease)
    }

    private class NativeLease(
        private val runtime: ReceiverCoverageRuntime,
        private val lease: ReceiverCoverageRuntime.Lease,
    ) : ScheduledProfileReceiverLease {
        override val fingerprint: String get() = lease.fingerprint
        override val residual: List<String> get() = lease.plan.residual
        override val today: String get() = lease.plan.today

        override fun acknowledge(completedOwnerDates: Collection<LocalDate>) =
            runtime.acknowledge(lease, completedOwnerDates)
    }
}
