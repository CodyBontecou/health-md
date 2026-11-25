package com.healthmd.data.scheduler

import com.healthmd.domain.model.ExportTarget
import kotlinx.serialization.Serializable
import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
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
    )

    companion object {
        /** Same-day refresh interval options, mirroring iOS Today Refresh. */
        val TODAY_REFRESH_MINUTE_OPTIONS = listOf(30, 60, 180, 360, 720)
        val TODAY_REFRESH_INTERVAL_OPTIONS: List<Int> = listOf(3, 6, 12)
        const val DEFAULT_TODAY_REFRESH_INTERVAL_HOURS = 3

        /** Nearest supported interval to [hours]; used by legacy-schedule migration. */
        fun clampTodayRefreshInterval(hours: Int): Int =
            TODAY_REFRESH_INTERVAL_OPTIONS.minByOrNull { kotlin.math.abs(it - hours) }
                ?: DEFAULT_TODAY_REFRESH_INTERVAL_HOURS
    }
}


/** Local wire v2 disables refresh for older readers while preserving every frozen residual. */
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
    val todayRefreshRequestedV2: Boolean? = null,
    val todayRefreshPersistenceVersion: Int = 0,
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
            dateWindow = value.dateWindow,
            lookbackDays = value.lookbackDays,
            todayRefreshEnabled = if (value.todayRefreshIntervalMinutes == null) value.todayRefreshEnabled else false,
            todayRefreshIntervalHours = value.todayRefreshIntervalHours,
            todayRefreshIntervalMinutes = value.todayRefreshIntervalMinutes,
            zoneId = value.zoneId,
            lastSuccessEpochMillis = value.lastSuccessEpochMillis,
            lastRefreshSuccessEpochMillis = value.lastRefreshSuccessEpochMillis,
            pendingExports = value.pendingExports,
            recoveryGeneration = value.recoveryGeneration,
            todayRefreshRequestedV2 = value.todayRefreshEnabled.takeIf { value.todayRefreshIntervalMinutes != null },
            todayRefreshPersistenceVersion = 2,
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
            dateWindow = wire.dateWindow,
            lookbackDays = wire.lookbackDays,
            todayRefreshEnabled = if (wire.todayRefreshIntervalMinutes == null) wire.todayRefreshEnabled else wire.todayRefreshPersistenceVersion == 2 && wire.todayRefreshRequestedV2 == true,
            todayRefreshIntervalHours = wire.todayRefreshIntervalHours,
            todayRefreshIntervalMinutes = wire.todayRefreshIntervalMinutes,
            zoneId = wire.zoneId,
            lastSuccessEpochMillis = wire.lastSuccessEpochMillis,
            lastRefreshSuccessEpochMillis = wire.lastRefreshSuccessEpochMillis,
            pendingExports = wire.pendingExports,
            recoveryGeneration = wire.recoveryGeneration,
        )
    }
}

/**
 * Each unsatisfied cadence boundary exports its full trailing window, including dates exported
 * by earlier occurrences. Frozen residuals take priority and Today Refresh stays independent.
 * Pure date math shared by AlarmManager arming and WorkManager execution.
 */
object ScheduledProfileOccurrenceMath {

    /**
     * Next boundary strictly after [nowMillis] for the entry's cadence and zone, or the next
     * same-day refresh slot when Today Refresh is enabled and comes first. Arming calls this so
     * one alarm covers whichever occurrence is earliest.
     */
    fun nextOccurrence(entry: ScheduledProfileEntry, nowMillis: Long): Instant? =
        nextOccurrences(entry, nowMillis).earliest

    internal data class NextOccurrences(val earliest: Instant?, val refresh: Instant?, val completed: Instant?)

    internal fun nextOccurrences(entry: ScheduledProfileEntry, nowMillis: Long): NextOccurrences {
        val cadenceNext = cadenceBoundary(entry, nowMillis, next = true)
        val refreshNext = nextRefreshOccurrence(entry, nowMillis)
        return NextOccurrences(listOfNotNull(cadenceNext, refreshNext).minOrNull(), refreshNext, cadenceNext)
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
        val now = Instant.ofEpochMilli(nowMillis)
        val today = now.atZone(zone).toLocalDate()
        return refreshSlots(entry, today, zone)
            .filter { it.isAfter(now) }
            .minOrNull()
            ?: refreshTime(today.plusDays(1), entry.hour * 60 + entry.minute, zone)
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
        val now = Instant.ofEpochMilli(nowMillis)
        val today = now.atZone(zone).toLocalDate()
        val latest = refreshSlots(entry, today, zone).filter { !it.isAfter(now) }.maxOrNull()?.toEpochMilli()
        val lastSuccess = entry.lastRefreshSuccessEpochMillis
        return latest?.takeIf { slot -> lastSuccess == null || slot > lastSuccess }
    }

    internal data class DueComparison(
        val today: Long,
        val boundary: Pair<Long, Long>?,
        val refresh: Long?,
    )

    internal fun dueComparison(entry: ScheduledProfileEntry, nowMillis: Long): DueComparison {
        val zone = entry.zone
        val today = Instant.ofEpochMilli(nowMillis).atZone(zone).toLocalDate().toEpochDay()
        val boundary = cadenceBoundary(entry, nowMillis, next = false)?.let {
            it.toEpochMilli() to it.atZone(zone).toLocalDate().toEpochDay()
        }
        return DueComparison(today, boundary, dueRefreshSlotMillis(entry, nowMillis))
    }

    private fun refreshTime(day: LocalDate, minute: Int, zone: ZoneId): Instant =
        day.atTime(minute / 60, minute % 60).atZone(zone).toInstant()

    private fun refreshSlots(entry: ScheduledProfileEntry, today: LocalDate, zone: ZoneId): Sequence<Instant> =
        (entry.hour * 60 + entry.minute until 1440 step entry.todayRefreshMinutes).asSequence()
            .map { refreshTime(today, it, zone) }

    internal data class RefreshComparison(
        val todaySlots: List<Long>,
        val tomorrowPreferred: Long,
        val next: Long?,
        val due: Long?,
    )

    internal sealed interface RefreshObservation {
        data class Next(val refresh: Instant?) : RefreshObservation
        data class Due(val occurrence: ScheduledProfileEntry.DueOccurrence?) : RefreshObservation
    }

    internal fun refreshComparison(
        entry: ScheduledProfileEntry,
        nowMillis: Long,
        observed: RefreshObservation,
    ): RefreshComparison? {
        // A frozen retry belongs to its original boundary and is outside the fresh refresh policy.
        if (observed is RefreshObservation.Due && observed.occurrence?.pendingExport != null) return null
        val zone = entry.zone
        val today = Instant.ofEpochMilli(nowMillis).atZone(zone).toLocalDate()
        return RefreshComparison(
            todaySlots = refreshSlots(entry, today, zone).map(Instant::toEpochMilli).toList(),
            tomorrowPreferred = refreshTime(today.plusDays(1), entry.hour * 60 + entry.minute, zone).toEpochMilli(),
            next = when (observed) {
                is RefreshObservation.Next -> observed.refresh?.toEpochMilli()
                is RefreshObservation.Due -> nextRefreshOccurrence(entry, nowMillis)?.toEpochMilli()
            },
            due = when (observed) {
                is RefreshObservation.Next -> dueRefreshSlotMillis(entry, nowMillis)
                is RefreshObservation.Due -> observed.occurrence?.refreshSlotMillis
            },
        )
    }

    /**
     * The latest unsatisfied boundary at or before [nowMillis], or a frozen residual / today slot.
     * A new completed-day occurrence always re-exports the full configured lookback ending the
     * day before its scheduled boundary, even if execution starts after midnight.
     */
    fun dueOccurrence(
        entry: ScheduledProfileEntry,
        nowMillis: Long,
    ): ScheduledProfileEntry.DueOccurrence? {
        if (!entry.isEnabled) return null
        val boundary = cadenceBoundary(entry, nowMillis, next = false)
        val zone = entry.zone

        val today = Instant.ofEpochMilli(nowMillis).atZone(zone).toLocalDate()
        val yesterday = today.minusDays(1)

        // Finish one frozen residual group before admitting newer profile settings or
        // owner dates. Exact dates and durable operation identity therefore survive profile edits.
        // Residual groups freeze completed-day owner dates only; a due refresh slot does not join
        // them and simply waits for its next slot once the residual clears.
        entry.pendingExports
            .sortedWith(
                compareBy<ScheduledProfilePendingExport> { it.fireAtMillis }
                    .thenBy { it.ownerEpochDays.minOrNull() ?: Long.MAX_VALUE }
                    .thenBy { it.id },
            )
            .firstNotNullOfOrNull { pending ->
                val dates = if (pending.refreshSlotMillis != null) pending.ownerDates
                    else pending.ownerDates.filterNot { it.isAfter(yesterday) }
                dates.takeIf { it.isNotEmpty() }?.let {
                    ScheduledProfileEntry.DueOccurrence(
                        entry = entry,
                        fireAtMillis = pending.fireAtMillis,
                        exportDates = it,
                        pendingExport = pending,
                        refreshSlotMillis = pending.refreshSlotMillis,
                    )
                }
            }
            ?.let { return it }

        val completedDates = if (boundary != null &&
            (entry.lastSuccessEpochMillis == null || entry.lastSuccessEpochMillis < boundary.toEpochMilli())
        ) {
            val fireDay = boundary.atZone(zone).toLocalDate()
            (entry.lookbackDays downTo 1).map { fireDay.minusDays(it.toLong()) }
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
                completedDates + today
            },
            refreshSlotMillis = refreshSlotMillis,
        )
    }

    private data class CadenceCalendar(val today: LocalDate, val anchor: LocalDate, val index: Long)

    private fun cadenceCalendar(entry: ScheduledProfileEntry, now: Instant): CadenceCalendar {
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
        return CadenceCalendar(today, anchor, Math.floorDiv(elapsed, stride).coerceAtLeast(0))
    }

    private fun cadenceDay(entry: ScheduledProfileEntry, anchor: LocalDate, index: Long): LocalDate {
        val offset = index * entry.cadenceValue.toLong()
        return when (entry.cadenceUnit) {
            ScheduledProfileCadenceUnit.DAY -> anchor.plusDays(offset)
            ScheduledProfileCadenceUnit.WEEK -> anchor.plusWeeks(offset)
            ScheduledProfileCadenceUnit.MONTH -> anchor.plusMonths(offset)
        }
    }

    private fun cadenceTime(entry: ScheduledProfileEntry, day: LocalDate): Instant =
        day.atTime(entry.hour, entry.minute).atZone(entry.zone).toInstant()

    /**
     * One anchored calendar calculation for arming and due evaluation. Otherwise every-N
     * schedules can invent intervening boundaries and replay a full lookback on off-cadence
     * wake-ups. Monthly addition starts from the original anchor (Jan 31 → Feb 28 → Mar 31).
     */
    private fun cadenceBoundary(entry: ScheduledProfileEntry, nowMillis: Long, next: Boolean): Instant? {
        val now = Instant.ofEpochMilli(nowMillis)
        val (_, anchor, current) = cadenceCalendar(entry, now)
        fun occurrence(index: Long) = cadenceTime(entry, cadenceDay(entry, anchor, index))
        val candidate = occurrence(current)
        val index = when {
            next && !candidate.isAfter(now) -> current + 1
            !next && candidate.isAfter(now) -> current - 1
            else -> current
        }
        return index.takeIf { it >= 0 }?.let(::occurrence)
    }

    internal data class CadenceComparison(
        val today: Long,
        val candidates: List<Pair<Long, Long>?>,
        val latest: Long?,
    )

    internal fun cadenceComparison(entry: ScheduledProfileEntry, nowMillis: Long): CadenceComparison {
        val (today, anchor, current) = cadenceCalendar(entry, Instant.ofEpochMilli(nowMillis))
        val candidates = ((current - 1)..(current + 1)).map { index ->
            if (index < 0) null else {
                val day = cadenceDay(entry, anchor, index)
                day.toEpochDay() to cadenceTime(entry, day).toEpochMilli()
            }
        }
        return CadenceComparison(today.toEpochDay(), candidates, cadenceBoundary(entry, nowMillis, next = false)?.toEpochMilli())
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

