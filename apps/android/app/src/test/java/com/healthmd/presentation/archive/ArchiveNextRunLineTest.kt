package com.healthmd.presentation.archive

import com.healthmd.presentation.schedule.ScheduleUiState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Archive's next-run card never promises a run that schedule access gates off. */
class ArchiveNextRunLineTest {
    private val run = ArchiveNextRun(profileName = "Default", atMillis = 1_800_000_000_000L)

    @Test
    fun scheduledRunShowsWithAccess() {
        assertEquals(ArchiveNextRunLine.Scheduled(run), ArchiveNextRunLine.of(listOf(run), hasScheduleAccess = true))
    }

    @Test
    fun lockedScheduleNeedsSubscriptionInsteadOfANextRun() {
        assertEquals(ArchiveNextRunLine.NeedsSubscription, ArchiveNextRunLine.of(listOf(run), hasScheduleAccess = false))
    }

    @Test
    fun nothingScheduledIsTheSameWithOrWithoutAccess() {
        assertEquals(ArchiveNextRunLine.NothingScheduled, ArchiveNextRunLine.of(emptyList(), hasScheduleAccess = true))
        assertEquals(ArchiveNextRunLine.NothingScheduled, ArchiveNextRunLine.of(emptyList(), hasScheduleAccess = false))
    }

    @Test
    fun theClinicsRunShowsWithoutASubscriptionEvenBehindAnEarlierLockedOne() {
        val own = run.copy(profileId = "own")
        val clinic = ArchiveNextRun("Example Clinic", run.atMillis + 1, "clinic")
        assertEquals(
            ArchiveNextRunLine.Scheduled(clinic),
            ArchiveNextRunLine.of(listOf(own, clinic), hasScheduleAccess = false, clinicManagedId = "clinic"),
        )
        assertEquals(
            ArchiveNextRunLine.Scheduled(own),
            ArchiveNextRunLine.of(listOf(own, clinic), hasScheduleAccess = true, clinicManagedId = "clinic"),
        )
        // The patient's own automation still needs one, with or without a clinic.
        assertEquals(
            ArchiveNextRunLine.NeedsSubscription,
            ArchiveNextRunLine.of(listOf(own), hasScheduleAccess = false, clinicManagedId = "clinic"),
        )
        assertEquals(
            ArchiveNextRunLine.NeedsSubscription,
            ArchiveNextRunLine.of(listOf(run), hasScheduleAccess = false, clinicManagedId = null),
        )
    }

    @Test
    fun scheduleAccessIsPurchaseOrClinicDestination() {
        assertFalse(ScheduleUiState().hasScheduleAccess)
        assertTrue(ScheduleUiState(isPurchased = true).hasScheduleAccess)
        assertTrue(ScheduleUiState(clinicDestinationAuthorized = true).hasScheduleAccess)
    }
}
