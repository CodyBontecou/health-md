package com.healthmd.data.scheduler

import com.healthmd.domain.model.ExportHours
import com.healthmd.domain.model.ExportTarget
import kotlinx.serialization.Serializable
import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.YearMonth
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters

/** Cadence unit for a scheduled profile entry, mirroring the iOS entry model. */
@Serializable
enum class ScheduledProfileCadenceUnit {
    DAY,
    WEEK,
    MONTH,
}

/** How a scheduled entry picks its dates. */
@Serializable
enum class ScheduledProfileDateWindow {
    /** Trailing N days ending yesterday (includes weekends; no ISO-week gaps). */
    PAST_COMPLETE_DAYS,

    /**
     * The same trailing N days plus the day of the run (iOS Include Today). The start stays put,
     * so the next run still re-exports this run's partial day once that day has ended.
     */
    PAST_COMPLETE_DAYS_THROUGH_TODAY,
}

/**
 * Frozen exact residual work from one interrupted or failed profile occurrence. Separate groups
 * keep durable operation identities from mixing with dates that require a fresh capture.
 */
@OptIn(kotlinx.serialization.ExperimentalSerializationApi::class)
@Serializable
data class ScheduledProfilePendingExport(
    val id: String,
    val ownerEpochDays: List<Long>,
    val fireAtMillis: Long,
    val settingsSnapshotJson: String,
    val target: ExportTarget,
    val profileName: String,
    val apiEndpointUrl: String? = null,
    val agentDataGatewayUrl: String? = null,
    val folderUri: String? = null,
    val folderDisplayName: String? = null,
    val durableOperationId: String? = null,
    @kotlinx.serialization.EncodeDefault(kotlinx.serialization.EncodeDefault.Mode.NEVER)
    val receiverCoverageJson: String? = null,
    @kotlinx.serialization.EncodeDefault(kotlinx.serialization.EncodeDefault.Mode.NEVER)
    val receiverPlanId: String? = null,
    @kotlinx.serialization.EncodeDefault(kotlinx.serialization.EncodeDefault.Mode.NEVER)
    val receiverDestinationBinding: String? = null,
    @kotlinx.serialization.EncodeDefault(kotlinx.serialization.EncodeDefault.Mode.NEVER)
    val receiverDestinationFingerprint: String? = null,
    /** Local Drive binding frozen with residual work; never part of portable setup. */
    val destinationId: String? = null,
    /** Accepted Morning refresh scope; legacy residuals retain their completed-day-only behavior. */
    @kotlinx.serialization.EncodeDefault(kotlinx.serialization.EncodeDefault.Mode.NEVER)
    val refreshSlotMillis: Long? = null,
    /** The window ended on the day of the run, so a same-day retry keeps that day. */
    @kotlinx.serialization.EncodeDefault(kotlinx.serialization.EncodeDefault.Mode.NEVER)
    val includesFireDay: Boolean = false,
) {
    val ownerDates: List<LocalDate>
        get() = ownerEpochDays.distinct().sorted().map(LocalDate::ofEpochDay)
}

/**
 * One scheduled-export configuration bound to exactly one export profile (Android phase 6).
 *
 * Mirrors iOS `ScheduledExportEntry`: cadence fields plus per-entry progress state so occurrence
 * math works independently per profile. Cancellation residuals freeze the original profile
 * destination and output snapshot until their exact owner dates are resolved.
 */
@Serializable(with = ScheduledProfileEntrySerializer::class)
data class ScheduledProfileEntry(
    val profileId: String,
    val isEnabled: Boolean = false,
    /** Anchor day establishing the repeating phase for custom cadences. */
    val anchorEpochDay: Long,
    /** ISO day-of-week for weekly entries (1 = Monday … 7 = Sunday). */
    val weekdayIso: Int = 1,
    val hour: Int = 8,
    val minute: Int = 0,
    val cadenceValue: Int = 1,
    val cadenceUnit: ScheduledProfileCadenceUnit = ScheduledProfileCadenceUnit.DAY,
    val dateWindow: ScheduledProfileDateWindow = ScheduledProfileDateWindow.PAST_COMPLETE_DAYS,
    /** Days exported by one completed-day run. */
    val lookbackDays: Int = 1,
    /** Whether today's partial file is also refreshed during the day (iOS Today Refresh parity). */
    val todayRefreshEnabled: Boolean = false,
    /** Shipped hour field remains 3/6/12; local v2 adds 30/60-minute intent separately. */
    val todayRefreshIntervalHours: Int = DEFAULT_TODAY_REFRESH_INTERVAL_HOURS,
    /** Local v2 minute intent. Legacy writers see refresh disabled, never a rounded schedule. */
    val todayRefreshIntervalMinutes: Int? = null,
    val zoneId: String = "UTC",
    /** Latest satisfied completed-day boundary; deduplicates occurrences, not overlapping dates. */
    val lastSuccessEpochMillis: Long? = null,
    /** Epoch millis of the most recent successful Today Refresh occurrence. */
    val lastRefreshSuccessEpochMillis: Long? = null,
    /** Exact frozen residual groups left by interrupted or failed automated export attempts. */
    val pendingExports: List<ScheduledProfilePendingExport> = emptyList(),
    /** Invalidates admitted work and its checkpoints after an explicit recovery discard. */
    val recoveryGeneration: Long = 0,
    /** Hours of the day this automation exports; null is All day. Not read by any export yet. */
    val hours: ExportHours? = null,
    /**
     * Clinic-managed entries only: a run also covers the days missed since the last success (phone
     * off, no network), never one before this day. Null keeps the plain [lookbackDays] window.
     */
    val catchUpFromEpochDay: Long? = null,
    /**
     * "Only update days that changed" (iOS `onlyUpdateChangedDays`): completed-day runs skip the
     * look-back days whose Health Connect data is unchanged. New entries opt in; entries saved
     * before this setting existed read as off and keep exporting the whole window.
     */
    val onlyUpdateChangedDays: Boolean = true,
) {
    init {
        require(lookbackDays in 1..30) { "Lookback must stay within 1..30." }
        require(hour in 0..23 && minute in 0..59) { "Preferred time is invalid." }
        require(cadenceValue >= 1) { "Cadence value must be positive." }
        require(weekdayIso in 1..7) { "Weekday must stay within ISO 1..7." }
        require(todayRefreshIntervalHours in TODAY_REFRESH_INTERVAL_OPTIONS) {
            "Today Refresh interval must be one of $TODAY_REFRESH_INTERVAL_OPTIONS hours."
        }
        require(todayRefreshIntervalMinutes == null || todayRefreshIntervalMinutes in listOf(30, 60)) {
            "Unsupported Today Refresh minute interval."
        }
        require(ZoneId.of(zoneId).id == zoneId) { "Zone id must be canonical." }
    }

    val todayRefreshMinutes: Int get() = todayRefreshIntervalMinutes ?: todayRefreshIntervalHours * 60

    fun withTodayRefreshMinutes(minutes: Int): ScheduledProfileEntry {
        require(minutes in TODAY_REFRESH_MINUTE_OPTIONS)
        return copy(
            todayRefreshIntervalMinutes = minutes.takeIf { it < 180 },
            todayRefreshIntervalHours = if (minutes >= 180) minutes / 60 else DEFAULT_TODAY_REFRESH_INTERVAL_HOURS,
        )
    }

    /** Whether each range ends on the day of the run instead of the day before (iOS Include Today). */
    val includeToday: Boolean get() = dateWindow == ScheduledProfileDateWindow.PAST_COMPLETE_DAYS_THROUGH_TODAY

    fun withIncludeToday(include: Boolean): ScheduledProfileEntry = copy(
        dateWindow = if (include) {
            ScheduledProfileDateWindow.PAST_COMPLETE_DAYS_THROUGH_TODAY
        } else {
            ScheduledProfileDateWindow.PAST_COMPLETE_DAYS
        },
    )

    val zone: ZoneId get() = ZoneId.of(zoneId)

    /** A due, actionable occurrence for one entry. */
    data class DueOccurrence(
        val entry: ScheduledProfileEntry,
        val fireAtMillis: Long,
        /** Data days to export; empty means nothing actionable at this boundary. */
        val exportDates: List<LocalDate>,
        /** Non-null when this run is retrying one exact frozen residual group. */
        val pendingExport: ScheduledProfilePendingExport? = null,
        /**
         * Non-null when a same-day refresh slot is part of this occurrence (the fire date of the
         * slot, not of the cadence boundary). A successful export of [java.time.LocalDate.now]'s
         * date advances [lastRefreshSuccessEpochMillis] by exactly this value. When the occurrence
         * carries no completed-day work, [fireAtMillis] equals this slot and must NOT advance the
         * completed-day catch-up frontier.
         */
        val refreshSlotMillis: Long? = null,
        /** The window ends on the boundary's own day, which was incomplete when it fired. */
        val includesFireDay: Boolean = false,
    )

    companion object {
        /** Same-day refresh interval options, mirroring iOS Today Refresh. */
        val TODAY_REFRESH_MINUTE_OPTIONS = listOf(30, 60, 180, 360, 720)
        val TODAY_REFRESH_INTERVAL_OPTIONS: List<Int> = listOf(3, 6, 12)
        const val DEFAULT_TODAY_REFRESH_INTERVAL_HOURS = 3
        /** Same limit as iPhone, and one admitted run holds at most 31 days. */
        const val MAX_CATCH_UP_DAYS = 30

        /** Nearest supported interval to [hours]; used by legacy-schedule migration. */
        fun clampTodayRefreshInterval(hours: Int): Int =
            TODAY_REFRESH_INTERVAL_OPTIONS.minByOrNull { kotlin.math.abs(it - hours) }
                ?: DEFAULT_TODAY_REFRESH_INTERVAL_HOURS
    }
}


/** Local wire v2 disables refresh for older readers while preserving every frozen residual. */
@OptIn(kotlinx.serialization.ExperimentalSerializationApi::class)
@Serializable
private data class ScheduledProfileEntryV2Wire(
    val profileId: String,
    val isEnabled: Boolean = false,
    /** Anchor day establishing the repeating phase for custom cadences. */
    val anchorEpochDay: Long,
    /** ISO day-of-week for weekly entries (1 = Monday … 7 = Sunday). */
    val weekdayIso: Int = 1,
    val hour: Int = 8,
    val minute: Int = 0,
    val cadenceValue: Int = 1,
    val cadenceUnit: ScheduledProfileCadenceUnit = ScheduledProfileCadenceUnit.DAY,
    val dateWindow: ScheduledProfileDateWindow = ScheduledProfileDateWindow.PAST_COMPLETE_DAYS,
    /** Days exported by one completed-day run. */
    val lookbackDays: Int = 1,
    /** Whether today's partial file is also refreshed during the day (iOS Today Refresh parity). */
    val todayRefreshEnabled: Boolean = false,
    /** Shipped hour field remains 3/6/12; local v2 adds 30/60-minute intent separately. */
    val todayRefreshIntervalHours: Int = ScheduledProfileEntry.DEFAULT_TODAY_REFRESH_INTERVAL_HOURS,
    /** Local v2 minute intent. Legacy writers see refresh disabled, never a rounded schedule. */
    val todayRefreshIntervalMinutes: Int? = null,
    val zoneId: String = "UTC",
    /** Latest satisfied completed-day boundary; deduplicates occurrences, not overlapping dates. */
    val lastSuccessEpochMillis: Long? = null,
    /** Epoch millis of the most recent successful Today Refresh occurrence. */
    val lastRefreshSuccessEpochMillis: Long? = null,
    /** Exact frozen residual groups left by interrupted or failed automated export attempts. */
    val pendingExports: List<ScheduledProfilePendingExport> = emptyList(),
    /** Invalidates admitted work and its checkpoints after an explicit recovery discard. */
    val recoveryGeneration: Long = 0,
    @kotlinx.serialization.EncodeDefault(kotlinx.serialization.EncodeDefault.Mode.NEVER)
    val hours: ExportHours? = null,
    val catchUpFromEpochDay: Long? = null,
    val todayRefreshRequestedV2: Boolean? = null,
    val todayRefreshPersistenceVersion: Int = 0,
    /**
     * Include Today travels beside [dateWindow], never as a new value of it: an older app fails to
     * read the whole list on an unknown window, but ignores this field and ends on yesterday.
     */
    val includeToday: Boolean = false,
    /** Absent in entries saved before the setting existed, which keep exporting every day. */
    val onlyUpdateChangedDays: Boolean = false,
)

object ScheduledProfileEntrySerializer : KSerializer<ScheduledProfileEntry> {
    override val descriptor: SerialDescriptor = ScheduledProfileEntryV2Wire.serializer().descriptor
    override fun serialize(encoder: Encoder, value: ScheduledProfileEntry) {
        encoder.encodeSerializableValue(ScheduledProfileEntryV2Wire.serializer(), ScheduledProfileEntryV2Wire(
            profileId = value.profileId,
            isEnabled = value.isEnabled,
            anchorEpochDay = value.anchorEpochDay,
            weekdayIso = value.weekdayIso,
            hour = value.hour,
            minute = value.minute,
            cadenceValue = value.cadenceValue,
            cadenceUnit = value.cadenceUnit,
            lookbackDays = value.lookbackDays,
            todayRefreshEnabled = if (value.todayRefreshIntervalMinutes == null) value.todayRefreshEnabled else false,
            todayRefreshIntervalHours = value.todayRefreshIntervalHours,
            todayRefreshIntervalMinutes = value.todayRefreshIntervalMinutes,
            zoneId = value.zoneId,
            lastSuccessEpochMillis = value.lastSuccessEpochMillis,
            lastRefreshSuccessEpochMillis = value.lastRefreshSuccessEpochMillis,
            pendingExports = value.pendingExports,
            recoveryGeneration = value.recoveryGeneration,
            hours = value.hours,
            catchUpFromEpochDay = value.catchUpFromEpochDay,
            todayRefreshRequestedV2 = value.todayRefreshEnabled.takeIf { value.todayRefreshIntervalMinutes != null },
            todayRefreshPersistenceVersion = 2,
            includeToday = value.includeToday,
            onlyUpdateChangedDays = value.onlyUpdateChangedDays,
        ))
    }
    override fun deserialize(decoder: Decoder): ScheduledProfileEntry {
        val wire = decoder.decodeSerializableValue(ScheduledProfileEntryV2Wire.serializer())
        return ScheduledProfileEntry(
            profileId = wire.profileId,
            isEnabled = wire.isEnabled,
            anchorEpochDay = wire.anchorEpochDay,
            weekdayIso = wire.weekdayIso,
            hour = wire.hour,
            minute = wire.minute,
            cadenceValue = wire.cadenceValue,
            cadenceUnit = wire.cadenceUnit,
            dateWindow = if (wire.includeToday) {
                ScheduledProfileDateWindow.PAST_COMPLETE_DAYS_THROUGH_TODAY
            } else {
                wire.dateWindow
            },
            lookbackDays = wire.lookbackDays,
            todayRefreshEnabled = if (wire.todayRefreshIntervalMinutes == null) wire.todayRefreshEnabled else wire.todayRefreshPersistenceVersion == 2 && wire.todayRefreshRequestedV2 == true,
            todayRefreshIntervalHours = wire.todayRefreshIntervalHours,
            todayRefreshIntervalMinutes = wire.todayRefreshIntervalMinutes,
            zoneId = wire.zoneId,
            lastSuccessEpochMillis = wire.lastSuccessEpochMillis,
            lastRefreshSuccessEpochMillis = wire.lastRefreshSuccessEpochMillis,
            pendingExports = wire.pendingExports,
            recoveryGeneration = wire.recoveryGeneration,
            hours = wire.hours,
            catchUpFromEpochDay = wire.catchUpFromEpochDay,
            onlyUpdateChangedDays = wire.onlyUpdateChangedDays,
        )
    }
}

/**
 * Each unsatisfied cadence boundary covers its full trailing window, including dates exported
 * by earlier occurrences; the worker then drops unchanged days when the entry asks for that. Frozen residuals take priority and Today Refresh stays independent.
 * Pure date math shared by AlarmManager arming and WorkManager execution.
 */
object ScheduledProfileOccurrenceMath {

    /**
     * Next boundary strictly after [nowMillis] for the entry's cadence and zone, or the next
     * same-day refresh slot when Today Refresh is enabled and comes first. Arming calls this so
     * one alarm covers whichever occurrence is earliest.
     */
    fun nextOccurrence(entry: ScheduledProfileEntry, nowMillis: Long): Instant? {
        val cadenceNext = cadenceBoundary(entry, nowMillis, next = true)
        val refreshNext = nextRefreshOccurrence(entry, nowMillis)
        return listOfNotNull(cadenceNext, refreshNext).minOrNull()
    }

    /**
     * Next same-day refresh slot strictly after [nowMillis], mirroring iOS
     * `ScheduleDateMath.nextTodayRefreshRunDate`: slots run at the preferred time plus civil-minute
     * intervals while they stay inside the same calendar day; after the last slot, the next is
     * tomorrow's preferred time (which coincides with the completed-day boundary).
     */
    fun nextRefreshOccurrence(entry: ScheduledProfileEntry, nowMillis: Long): Instant? {
        if (!entry.isEnabled || !entry.todayRefreshEnabled) return null
        val zone = entry.zone
        val now = Instant.ofEpochMilli(nowMillis).atZone(zone)
        val today = now.toLocalDate()
        return generateSequence(entry.hour * 60 + entry.minute) { it + entry.todayRefreshMinutes }
            .takeWhile { it < 1440 }
            .map { today.atTime(it / 60, it % 60).atZone(zone).toInstant() }
            .filter { it.isAfter(now.toInstant()) }
            .minOrNull()
            ?: today.plusDays(1).atTime(LocalTime.of(entry.hour, entry.minute)).atZone(zone).toInstant()

    }

    /**
     * The latest refresh slot at or before [nowMillis] that has not yet succeeded, mirroring iOS
     * `ScheduleDateMath.shouldRunScheduledOccurrence` for `.todayRefresh`: slots only count on the
     * current calendar day, and a slot at or before [ScheduledProfileEntry.lastRefreshSuccessEpochMillis]
     * already ran. Returns null when refresh is disabled or every slot already succeeded.
     */
    fun dueRefreshSlotMillis(entry: ScheduledProfileEntry, nowMillis: Long): Long? {
        if (!entry.isEnabled || !entry.todayRefreshEnabled) return null
        val zone = entry.zone
        val now = Instant.ofEpochMilli(nowMillis).atZone(zone)
        val today = now.toLocalDate()
        val interval = entry.todayRefreshMinutes
        var latest: Long? = null
        var slotMinute = entry.hour * 60 + entry.minute
        while (slotMinute < 1440) {
            val candidate = today.atTime(LocalTime.of(slotMinute / 60, slotMinute % 60)).atZone(zone)
            if (!candidate.toInstant().isAfter(now.toInstant())) {
                latest = maxOf(latest ?: Long.MIN_VALUE, candidate.toInstant().toEpochMilli())
            }
            slotMinute += interval
        }
        val lastSuccess = entry.lastRefreshSuccessEpochMillis
        return latest?.takeIf { slot -> lastSuccess == null || slot > lastSuccess }
    }

    /** Latest cadence boundary or same-day refresh slot at or before [nowMillis], satisfied or not. */
    fun latestOccurrence(entry: ScheduledProfileEntry, nowMillis: Long): Instant? = listOfNotNull(
        cadenceBoundary(entry, nowMillis, next = false),
        dueRefreshSlotMillis(entry.copy(lastRefreshSuccessEpochMillis = null), nowMillis)
            ?.let(Instant::ofEpochMilli),
    ).maxOrNull()

    /**
     * The latest unsatisfied boundary at or before [nowMillis], or a frozen residual / today slot.
     * A new completed-day occurrence always re-exports the full configured lookback ending the
     * day before its scheduled boundary (or on that boundary's day with Include Today), even if
     * execution starts after midnight.
     *
     * [deferredThroughMillis] gives newer work a turn after a residual failed for good: groups
     * frozen at or before it are left for the next alarm. A new occurrence then runs only when it
     * shares no day with a waiting group, whose older capture could otherwise overwrite its files.
     */
    fun dueOccurrence(
        entry: ScheduledProfileEntry,
        nowMillis: Long,
        deferredThroughMillis: Long? = null,
    ): ScheduledProfileEntry.DueOccurrence? {
        if (!entry.isEnabled) return null
        val yesterday = Instant.ofEpochMilli(nowMillis).atZone(entry.zone).toLocalDate().minusDays(1)

        // Finish one frozen residual group before admitting newer profile settings or
        // owner dates. Exact dates and durable operation identity therefore survive profile edits.
        // A group without a refresh slot or an Include Today window holds completed days only; a
        // due refresh slot does not join it and runs on its own once the residual clears.
        val (deferred, actionable) = entry.pendingExports
            .partition { deferredThroughMillis != null && it.fireAtMillis <= deferredThroughMillis }
        actionable
            .sortedWith(
                compareBy<ScheduledProfilePendingExport> { it.fireAtMillis }
                    .thenBy { it.ownerEpochDays.minOrNull() ?: Long.MAX_VALUE }
                    .thenBy { it.id },
            )
            .firstNotNullOfOrNull { pending ->
                val dates = if (pending.refreshSlotMillis != null || pending.includesFireDay) pending.ownerDates
                    else pending.ownerDates.filterNot { it.isAfter(yesterday) }
                dates.takeIf { it.isNotEmpty() }?.let {
                    ScheduledProfileEntry.DueOccurrence(
                        entry = entry,
                        fireAtMillis = pending.fireAtMillis,
                        exportDates = it,
                        pendingExport = pending,
                        refreshSlotMillis = pending.refreshSlotMillis,
                        includesFireDay = pending.includesFireDay,
                    )
                }
            }
            ?.let { return it }

        val deferredDates = deferred.flatMapTo(hashSetOf()) { it.ownerDates }
        return newOccurrence(entry, nowMillis)?.takeIf { due -> due.exportDates.none { it in deferredDates } }
    }

    /** The latest unsatisfied boundary and/or today slot, ignoring frozen residuals. */
    private fun newOccurrence(entry: ScheduledProfileEntry, nowMillis: Long): ScheduledProfileEntry.DueOccurrence? {
        val boundary = cadenceBoundary(entry, nowMillis, next = false)
        val zone = entry.zone
        val today = Instant.ofEpochMilli(nowMillis).atZone(zone).toLocalDate()

        val completedDates = if (boundary != null &&
            (entry.lastSuccessEpochMillis == null || entry.lastSuccessEpochMillis < boundary.toEpochMilli())
        ) {
            val fireDay = boundary.atZone(zone).toLocalDate()
            val lastOffset = if (entry.includeToday) 0 else 1
            (windowDays(entry, fireDay) downTo lastOffset).map { fireDay.minusDays(it.toLong()) }
        } else {
            emptyList()
        }

        // A refresh can join a new completed-day occurrence, but must not replay its lookback
        // after that boundary succeeded. Refresh-only runs never advance the cadence marker.
        val refreshSlotMillis = dueRefreshSlotMillis(entry, nowMillis)
        if (completedDates.isEmpty()) {
            val slot = refreshSlotMillis ?: return null
            return ScheduledProfileEntry.DueOccurrence(
                entry = entry,
                fireAtMillis = slot,
                exportDates = listOf(today),
                refreshSlotMillis = slot,
            )
        }

        return ScheduledProfileEntry.DueOccurrence(
            entry = entry,
            fireAtMillis = checkNotNull(boundary).toEpochMilli(),
            exportDates = if (refreshSlotMillis == null) {
                completedDates
            } else {
                (completedDates + today).distinct()
            },
            refreshSlotMillis = refreshSlotMillis,
            includesFireDay = entry.includeToday,
        )
    }

    /** The lookback, or for a catch-up entry every day since the last success's own boundary day. */
    private fun windowDays(entry: ScheduledProfileEntry, fireDay: LocalDate): Int {
        val floor = entry.catchUpFromEpochDay ?: return entry.lookbackDays
        val covered = entry.lastSuccessEpochMillis
            ?.let { Instant.ofEpochMilli(it).atZone(entry.zone).toLocalDate().toEpochDay() } ?: floor
        return (fireDay.toEpochDay() - maxOf(floor, covered))
            .coerceIn(entry.lookbackDays.toLong(), ScheduledProfileEntry.MAX_CATCH_UP_DAYS.toLong()).toInt()
    }

    /**
     * One anchored calendar calculation for arming and due evaluation. Otherwise every-N
     * schedules can invent intervening boundaries and replay a full lookback on off-cadence
     * wake-ups. Monthly addition starts from the original anchor (Jan 31 → Feb 28 → Mar 31).
     */
    private fun cadenceBoundary(entry: ScheduledProfileEntry, nowMillis: Long, next: Boolean): Instant? {
        val now = Instant.ofEpochMilli(nowMillis)
        val today = now.atZone(entry.zone).toLocalDate()
        val savedAnchor = LocalDate.ofEpochDay(entry.anchorEpochDay)
        val anchor = if (entry.cadenceUnit == ScheduledProfileCadenceUnit.WEEK) {
            savedAnchor.with(TemporalAdjusters.nextOrSame(DayOfWeek.of(entry.weekdayIso)))
        } else {
            savedAnchor
        }
        val elapsed = when (entry.cadenceUnit) {
            ScheduledProfileCadenceUnit.DAY -> ChronoUnit.DAYS.between(anchor, today)
            ScheduledProfileCadenceUnit.WEEK -> Math.floorDiv(ChronoUnit.DAYS.between(anchor, today), 7L)
            ScheduledProfileCadenceUnit.MONTH -> ChronoUnit.MONTHS.between(YearMonth.from(anchor), YearMonth.from(today))
        }
        val stride = entry.cadenceValue.toLong()
        var index = Math.floorDiv(elapsed, stride).coerceAtLeast(0)
        fun occurrence(index: Long): Instant {
            val offset = index * stride
            val day = when (entry.cadenceUnit) {
                ScheduledProfileCadenceUnit.DAY -> anchor.plusDays(offset)
                ScheduledProfileCadenceUnit.WEEK -> anchor.plusWeeks(offset)
                ScheduledProfileCadenceUnit.MONTH -> anchor.plusMonths(offset)
            }
            return day.atTime(entry.hour, entry.minute).atZone(entry.zone).toInstant()
        }
        val candidate = occurrence(index)
        if (next && !candidate.isAfter(now)) index++
        if (!next && candidate.isAfter(now)) index--
        return index.takeIf { it >= 0 }?.let(::occurrence)
    }

}

/** Coalescing helper shared with the push scheduler mirror (earliest preferred time wins). */
object ScheduledProfileWorkerCoalescing {

    /** The enabled entry (or legacy schedule) with the earliest preferred time-of-day. */
    fun earliestPreferred(
        entries: List<ScheduledProfileEntry>,
        legacyHour: Int?,
        legacyMinute: Int?,
    ): Pair<Int, Int>? =
        (
            entries.filter { it.isEnabled }.map { it.hour to it.minute } +
                listOfNotNull(
                    legacyHour?.takeIf { it >= 0 }?.let { hour -> hour to (legacyMinute ?: 0) },
                )
            ).minByOrNull { (hour, minute) -> hour * 60 + minute }
}

