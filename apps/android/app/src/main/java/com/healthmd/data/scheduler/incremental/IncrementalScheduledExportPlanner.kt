package com.healthmd.data.scheduler.incremental

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.serialization.Serializable

// Incremental scheduled exports (iOS `IncrementalScheduledExportPlanner`).
//
// A profile run with "Only update days that changed" on rewrites only the look-back days whose
// Health Connect data changed since the last successful run, days whose files are missing, and
// today and yesterday. Everything in this file is pure so the rules are tested without a device.

/** One added or edited record. Health Connect keeps a record's id when it is edited. */
data class IncrementalRecordChange(val recordId: String, val start: Instant, val end: Instant)

/** Changes to one Health Connect record type since its saved token. */
data class IncrementalTypeChanges(
    val recordType: String,
    /**
     * The read had no usable token (first run for this type, or an expired token). [upserted]
     * then lists every record from the window's start on, not a delta.
     */
    val startedWithoutToken: Boolean,
    val upserted: List<IncrementalRecordChange> = emptyList(),
    val deletedIds: Set<String> = emptySet(),
    /** Saved once the export succeeds. */
    val newToken: String,
) {
    /** Tokens and record ids stay out of logs. */
    override fun toString(): String =
        "IncrementalTypeChanges($recordType, upserted=${upserted.size}, deleted=${deletedIds.size})"
}

object IncrementalExportDayMapper {
    /** Bounds the walk, so a corrupt multi-year record cannot spin. */
    private const val MAX_DAYS = 400

    /**
     * Every calendar day a record overlaps. The end is exclusive: a record ending exactly at
     * midnight does not touch the next day. A zero-length or inverted record belongs to its start day.
     */
    fun days(start: Instant, end: Instant, zone: ZoneId): List<LocalDate> {
        val first = start.atZone(zone).toLocalDate()
        if (end <= start) return listOf(first)
        val last = end.minusNanos(1).atZone(zone).toLocalDate()
        return generateSequence(first) { it.plusDays(1) }.takeWhile { it <= last }.take(MAX_DAYS).toList()
    }
}

/** The last successful run's tokens and record-day index. */
@Serializable
data class IncrementalExportCommittedState(
    val version: Int = CURRENT_VERSION,
    /** [IncrementalExportFingerprint] of the run. */
    val fingerprint: String,
    /** Health Connect changes token per record type. */
    val tokens: Map<String, String>,
    /**
     * Epoch days per record id and type, from the window's start on. Health Connect reports a
     * deleted record only by id, so this index is how a deletion finds the days it affected. Days
     * outside the window are kept: a later window exports them for the first time.
     */
    val recordDays: Map<String, Map<String, List<Long>>>,
    /**
     * The days of the run's window; other indexed days were not exported by it. Not a range: a late
     * run that also refreshes today leaves out the days between its last completed day and today.
     */
    val coveredEpochDays: Set<Long>,
) {
    override fun toString(): String = "IncrementalExportCommittedState(v$version, types=${tokens.size})"

    companion object {
        const val CURRENT_VERSION = 1
    }
}

@Serializable
enum class IncrementalExportMode { INCREMENTAL, FULL }

@Serializable
enum class IncrementalExportFullReason {
    /** No saved state: first run, reinstall, or "Re-export everything". */
    NO_SAVED_STATE,

    /** A record type had no usable token (newly exported or expired). */
    TOKEN_UNAVAILABLE,
    SETTINGS_CHANGED,

    /** Health Connect could not report changes, so nothing can be skipped safely. */
    CHANGES_FAILED,
}

/** What a run did, shown on the Schedule page. */
@Serializable
data class IncrementalRunSummary(
    val mode: IncrementalExportMode,
    val fullReason: IncrementalExportFullReason? = null,
    /** Days written, sorted. */
    val updatedEpochDays: List<Long>,
    /** Excludes days written only because they are today or yesterday. */
    val changedDayCount: Int,
    val unchangedDayCount: Int,
) {
    val updatedDays: List<LocalDate> get() = updatedEpochDays.map(LocalDate::ofEpochDay)
}

data class IncrementalExportPlan(
    /** Always a subset of the window, sorted. */
    val datesToExport: List<LocalDate>,
    val summary: IncrementalRunSummary,
    /** Saved only after the run succeeds. Null keeps the saved state as it was. */
    val nextState: IncrementalExportCommittedState?,
)

object IncrementalExportPlanner {
    /** Today and yesterday are always rewritten: providers still recompute recent values. */
    private const val SAFETY_WINDOW_DAYS = 2L

    data class Input(
        /** The full look-back window, as the schedule computed it. */
        val windowDates: List<LocalDate>,
        val zone: ZoneId,
        val today: LocalDate,
        val previous: IncrementalExportCommittedState?,
        val fingerprint: String,
        /** Null when Health Connect could not report changes. */
        val changes: List<IncrementalTypeChanges>?,
        val missingFileDays: Set<LocalDate> = emptySet(),
        /** Days a pending recovery still owns; never skipped. */
        val pendingDays: Set<LocalDate> = emptySet(),
    )

    fun plan(input: Input): IncrementalExportPlan {
        val window = input.windowDates.toSortedSet()
        require(window.isNotEmpty()) { "An export window needs at least one day." }
        val changes = input.changes
            ?: return full(window, IncrementalExportFullReason.CHANGES_FAILED, nextState = null)

        val changed = mutableSetOf<LocalDate>()
        val firstDay = window.first().toEpochDay()
        val index = changes.associate { type ->
            val saved = input.previous?.recordDays?.get(type.recordType)
                .takeUnless { type.startedWithoutToken }.orEmpty().toMutableMap()
            fun markChanged(days: List<Long>?) = days.orEmpty().mapTo(changed, LocalDate::ofEpochDay)
            type.deletedIds.forEach { markChanged(saved.remove(it)) }
            for (record in type.upserted) {
                // An edit can move a record, so the days it used to cover changed too.
                markChanged(saved.remove(record.recordId))
                val days = IncrementalExportDayMapper.days(record.start, record.end, input.zone)
                    .map(LocalDate::toEpochDay).filter { it >= firstDay }
                if (days.isEmpty()) continue
                markChanged(days)
                saved[record.recordId] = days
            }
            type.recordType to saved.mapValues { (_, days) -> days.filter { it >= firstDay } }
                .filterValues { it.isNotEmpty() }
        }
        val nextState = IncrementalExportCommittedState(
            fingerprint = input.fingerprint,
            tokens = changes.associate { it.recordType to it.newToken },
            recordDays = index,
            coveredEpochDays = window.mapTo(linkedSetOf(), LocalDate::toEpochDay),
        )

        val previous = input.previous
        val reason = when {
            previous == null -> IncrementalExportFullReason.NO_SAVED_STATE
            previous.fingerprint != input.fingerprint -> IncrementalExportFullReason.SETTINGS_CHANGED
            changes.any { it.startedWithoutToken } -> IncrementalExportFullReason.TOKEN_UNAVAILABLE
            else -> null
        }
        if (previous == null || reason != null) return full(window, reason, nextState)

        // Days the last run's window left out may hold records the saved tokens already covered, such
        // as the morning of that run. That run did not export them, so they count as changed.
        index.values.forEach { records ->
            records.values.forEach { days ->
                days.filter { it !in previous.coveredEpochDays }.mapTo(changed, LocalDate::ofEpochDay)
            }
        }

        val rewritten = (changed + input.missingFileDays).filterTo(sortedSetOf()) { it in window }
        val always = (0 until SAFETY_WINDOW_DAYS).map { input.today.minusDays(it) } + input.pendingDays
        // A window that ended days ago can hold nothing to do; a run always writes at least one day.
        val dates = (rewritten + always.filter { it in window }).ifEmpty { setOf(window.last()) }.sorted()
        return IncrementalExportPlan(
            datesToExport = dates,
            summary = IncrementalRunSummary(
                mode = IncrementalExportMode.INCREMENTAL,
                updatedEpochDays = dates.map(LocalDate::toEpochDay),
                changedDayCount = rewritten.size,
                unchangedDayCount = window.size - dates.size,
            ),
            nextState = nextState,
        )
    }

    private fun full(
        window: Set<LocalDate>,
        reason: IncrementalExportFullReason?,
        nextState: IncrementalExportCommittedState?,
    ) = IncrementalExportPlan(
        datesToExport = window.toList(),
        summary = IncrementalRunSummary(
            mode = IncrementalExportMode.FULL,
            fullReason = reason,
            updatedEpochDays = window.map(LocalDate::toEpochDay),
            changedDayCount = window.size,
            unchangedDayCount = 0,
        ),
        nextState = nextState,
    )
}
