package com.healthmd.data.scheduler

import java.time.LocalDate
import java.util.Collections
import java.util.UUID

/** Native receiver preparation for the already owned scheduled API occurrence. */
interface ScheduledProfileReceiverCoverage {
    fun readConfiguration(profileId: String): String?

    suspend fun prepareBinding(
        configurationJson: String,
        endpoint: String,
        settingsSnapshotJson: String,
        ianaTimeZone: String,
    ): ScheduledProfileReceiverBinding?

    suspend fun openAdmitted(
        occurrence: ScheduledProfileReceiverOccurrence,
        authorized: suspend () -> Boolean,
    ): ScheduledProfileReceiverLease?
}

class ScheduledProfileReceiverBinding internal constructor(
    val destinationBinding: String,
    val fingerprint: String,
)

class ScheduledProfileReceiverOccurrence internal constructor(
    val workId: UUID,
    val profileId: String,
    val recoveryGeneration: Long,
    val planId: String,
    val fireAtMillis: Long,
    val nowMillis: Long,
    val configurationJson: String,
    val endpoint: String,
    val settingsSnapshotJson: String,
    val expectedBinding: String,
    val expectedFingerprint: String?,
    ownerDates: List<LocalDate>,
    val hasRefreshSlot: Boolean,
) {
    val ownerDates: List<LocalDate> = Collections.unmodifiableList(ArrayList(ownerDates))
}

interface ScheduledProfileReceiverLease {
    val fingerprint: String
    val residual: List<String>
    val today: String

    fun acknowledge(completedOwnerDates: Collection<LocalDate>)
}
