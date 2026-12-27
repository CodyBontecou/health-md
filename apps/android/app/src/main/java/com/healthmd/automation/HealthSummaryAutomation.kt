package com.healthmd.automation

import android.os.Bundle
import com.healthmd.data.export.ExportOrchestrator
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.repository.HealthRepository
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlin.math.roundToInt

/**
 * Read-only day summary for `GET_HEALTH_SUMMARY`; mirrors Apple's "Get Health Summary for a Date"
 * (`GetHealthSummaryForDateIntent`). Missing values omit their key — never 0.
 */
internal object HealthSummaryAutomation {
    const val EXTRA_SUMMARY_DATE = "com.healthmd.android.extra.SUMMARY_DATE"
    const val EXTRA_STEPS = "com.healthmd.android.extra.STEPS"
    const val EXTRA_ACTIVE_CALORIES_KCAL = "com.healthmd.android.extra.ACTIVE_CALORIES_KCAL"
    const val EXTRA_EXERCISE_MINUTES = "com.healthmd.android.extra.EXERCISE_MINUTES"
    const val EXTRA_WALKING_RUNNING_DISTANCE_M = "com.healthmd.android.extra.WALKING_RUNNING_DISTANCE_M"
    const val EXTRA_FLIGHTS_CLIMBED = "com.healthmd.android.extra.FLIGHTS_CLIMBED"
    const val EXTRA_SLEEP_HOURS = "com.healthmd.android.extra.SLEEP_HOURS"
    const val EXTRA_RESTING_HEART_RATE = "com.healthmd.android.extra.RESTING_HEART_RATE"
    const val EXTRA_AVERAGE_HEART_RATE = "com.healthmd.android.extra.AVERAGE_HEART_RATE"
    /** Health Connect RMSSD; Apple's equivalent is SDNN, so the name is distinct. */
    const val EXTRA_HRV_RMSSD_MS = "com.healthmd.android.extra.HRV_RMSSD_MS"
    const val EXTRA_WORKOUT_COUNT = "com.healthmd.android.extra.WORKOUT_COUNT"
    const val EXTRA_SUMMARY_TEXT = "com.healthmd.android.extra.SUMMARY_TEXT"

    internal const val MESSAGE_INVALID_DATE = "Invalid date"
    internal const val MESSAGE_READ_DENIED = "Health data access denied"
    internal const val MESSAGE_READ_FAILED = "Health data read failed"
    internal const val MESSAGE_ACCESS_DISABLED =
        "Health summary access is off. Turn on Settings > Allow automations to read health summaries."
    /** Failure reason when the user has not opted in (see [HealthSummaryAccess]). */
    const val FAILURE_REASON_ACCESS_DISABLED = "HEALTH_SUMMARY_ACCESS_DISABLED"

    class Result(val code: Int, val message: String, val extras: Bundle)

    /** Read-only: summary detail, no files, no history entry, no free-quota use. */
    suspend fun resolve(
        repository: HealthRepository,
        rawDate: String?,
        today: LocalDate,
        accessEnabled: Boolean,
    ): Result {
        // The opt-in comes first: nothing about the caller's request is read or validated without it.
        if (!accessEnabled) {
            return Result(
                AutomationReceiver.RESULT_CANCELED,
                MESSAGE_ACCESS_DISABLED,
                Bundle().apply {
                    putString(AutomationReceiver.EXTRA_FAILURE_REASON, FAILURE_REASON_ACCESS_DISABLED)
                },
            )
        }
        val date = if (rawDate.isNullOrBlank()) today else parseDate(rawDate)
            ?: return Result(AutomationReceiver.RESULT_INVALID_INPUT, MESSAGE_INVALID_DATE, Bundle.EMPTY)
        val data = try {
            if (!repository.hasPermissions()) {
                return failure(
                    AutomationReceiver.RESULT_CANCELED,
                    AutomationReceiver.PROTOCOL_HEALTH_PERMISSIONS_MISSING,
                    ExportFailureReason.ACCESS_DENIED,
                )
            }
            repository.fetchHealthDataRange(listOf(date), includeGranularData = false).first()
                .also { it.allProvidersFailure()?.let { error -> throw error } }
        } catch (e: CancellationException) {
            throw e
        } catch (e: SecurityException) {
            // Any read permission passes the check above; Health Connect can still refuse the read
            // (no background or history access, or a type such as steps not granted).
            return failure(AutomationReceiver.RESULT_CANCELED, MESSAGE_READ_DENIED, ExportOrchestrator.classifyReadFailure(e))
        } catch (e: Exception) {
            return failure(AutomationReceiver.RESULT_FAILURE, MESSAGE_READ_FAILED, ExportOrchestrator.classifyReadFailure(e))
        }
        return Result(AutomationReceiver.RESULT_SUCCESS, summaryText(data), toBundle(date, data))
    }

    private fun failure(code: Int, message: String, reason: ExportFailureReason) =
        Result(code, message, Bundle().apply { putString(AutomationReceiver.EXTRA_FAILURE_REASON, reason.name) })

    /** "All connected sources" records provider errors instead of throwing; no success is a failed read, not an empty day. */
    private fun HealthData.allProvidersFailure(): Exception? {
        val provenance = compatibilityProvenance ?: return null
        if (provenance.providerIdsSucceeded.isNotEmpty()) return null
        val failures = provenance.providerFailures
        val denied = failures.firstOrNull { it.errorType == "SecurityException" }
        return if (denied != null) SecurityException(denied.message)
        else IllegalStateException(failures.firstNotNullOfOrNull { it.message })
    }

    /** ISO yyyy-MM-dd; absent or unparseable input is null so the caller can decide. */
    fun parseDate(raw: String?): LocalDate? =
        raw?.let { runCatching { LocalDate.parse(it.trim()) }.getOrNull() }

    fun sleepHours(data: HealthData): Double? =
        data.sleep.totalDuration.inWholeMilliseconds.takeIf { it > 0 }?.let { it / 3_600_000.0 }

    fun toBundle(date: LocalDate, data: HealthData): Bundle = Bundle().apply {
        putString(EXTRA_SUMMARY_DATE, date.toString())
        data.activity.steps?.let { putInt(EXTRA_STEPS, it) }
        data.activity.activeCalories?.let { putDouble(EXTRA_ACTIVE_CALORIES_KCAL, it) }
        data.activity.exerciseMinutes?.let { putDouble(EXTRA_EXERCISE_MINUTES, it) }
        data.activity.walkingRunningDistance?.let { putDouble(EXTRA_WALKING_RUNNING_DISTANCE_M, it) }
        data.activity.flightsClimbed?.let { putInt(EXTRA_FLIGHTS_CLIMBED, it) }
        sleepHours(data)?.let { putDouble(EXTRA_SLEEP_HOURS, it) }
        data.heart.restingHeartRate?.let { putDouble(EXTRA_RESTING_HEART_RATE, it) }
        data.heart.averageHeartRate?.let { putDouble(EXTRA_AVERAGE_HEART_RATE, it) }
        data.heart.hrv?.let { putDouble(EXTRA_HRV_RMSSD_MS, it) }
        putInt(EXTRA_WORKOUT_COUNT, data.workouts.size)
        putString(EXTRA_SUMMARY_TEXT, summaryText(data))
    }

    /** Same wording as Apple's `HealthSummary.dialogString()`. */
    fun summaryText(data: HealthData): String {
        val parts = mutableListOf<String>()
        data.activity.steps?.let { parts += "$it steps" }
        data.activity.activeCalories?.let { parts += "${it.roundToInt()} active kcal" }
        sleepHours(data)?.let { h ->
            val hours = h.toInt()
            val minutes = ((h - hours) * 60).toInt()
            parts += "${hours}h ${minutes}m sleep"
        }
        data.heart.restingHeartRate?.let { parts += "${it.roundToInt()} bpm resting HR" }
        val workouts = data.workouts.size
        if (workouts > 0) parts += if (workouts == 1) "1 workout" else "$workouts workouts"
        return if (parts.isEmpty()) "No health data for that day." else parts.joinToString(", ") + "."
    }
}
