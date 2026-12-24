package com.healthmd.domain.billing

import java.time.LocalDate
import java.time.ZoneOffset

/**
 * Shared access rules mirrored from the iOS PurchaseManager.
 * The first export is free, and on Android the notes saved by first-run setup don't count as it
 * (owner decision 2026-12-24; iOS still counts them). Trials remain store-backed subscription entitlements.
 * Historical counters and legacy unlock decisions remain migration-compatible.
 */
object FreemiumPolicy {
    const val FREE_EXPORT_LIMIT = 1
    private const val HISTORICAL_EXPORT_LIMIT = 5
    private const val LEGACY_FREE_EXPORT_LIMIT = 3

    /** Android equivalent of iOS' grandfather cutoff date. */
    val grandfatherCutoffDate: LocalDate = LocalDate.of(2026, 4, 26)

    private val grandfatherCutoffMillis: Long = grandfatherCutoffDate
        .atStartOfDay()
        .toInstant(ZoneOffset.UTC)
        .toEpochMilli()

    /** Only completed first and third free actions offer a next step. Never replay old milestones. */
    fun guidanceMilestone(usedCount: Int, isUnlocked: Boolean): Int? =
        null

    fun sanitizedUsedCount(count: Int): Int = count.coerceIn(0, HISTORICAL_EXPORT_LIMIT)

    fun remainingExports(usedCount: Int): Int =
        (FREE_EXPORT_LIMIT - sanitizedUsedCount(usedCount)).coerceAtLeast(0)

    fun usedCountFromLegacyRemaining(remainingCount: Int): Int =
        sanitizedUsedCount(
            LEGACY_FREE_EXPORT_LIMIT - remainingCount.coerceIn(0, LEGACY_FREE_EXPORT_LIMIT)
        )

    fun canExport(isUnlocked: Boolean, freeExportsUsed: Int): Boolean =
        isUnlocked || remainingExports(freeExportsUsed) > 0

    /**
     * First-run setup may save its notes once without using the free export. Finished setup never
     * gets this back, so replaying setup can't earn more exports, and an install that already used
     * its free export doesn't get one either.
     */
    fun isSetupExportAvailable(setupExportUsed: Boolean, hasCompletedSetup: Boolean, freeExportsUsed: Int): Boolean =
        !setupExportUsed && !hasCompletedSetup && remainingExports(freeExportsUsed) > 0

    fun isLegacyUnlock(firstInstallTimeMillis: Long): Boolean =
        firstInstallTimeMillis < grandfatherCutoffMillis
}
