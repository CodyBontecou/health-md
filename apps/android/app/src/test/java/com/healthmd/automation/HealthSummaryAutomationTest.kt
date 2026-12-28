package com.healthmd.automation

import com.google.common.truth.Truth.assertThat
import com.healthmd.data.health.HealthDataMerger
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HeartData
import com.healthmd.domain.model.ProviderFailureProvenance
import com.healthmd.domain.model.SleepData
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import kotlin.time.Duration.Companion.minutes
import java.time.LocalDate

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class HealthSummaryAutomationTest {
    private val date = LocalDate.of(2026, 12, 21)

    @Test fun missingValuesOmitKeysNeverZero() {
        val b = HealthSummaryAutomation.toBundle(date, HealthData(date = date))
        assertThat(b.getString(HealthSummaryAutomation.EXTRA_SUMMARY_DATE)).isEqualTo("2026-12-21")
        listOf(
            HealthSummaryAutomation.EXTRA_STEPS, HealthSummaryAutomation.EXTRA_ACTIVE_CALORIES_KCAL,
            HealthSummaryAutomation.EXTRA_EXERCISE_MINUTES, HealthSummaryAutomation.EXTRA_WALKING_RUNNING_DISTANCE_M,
            HealthSummaryAutomation.EXTRA_FLIGHTS_CLIMBED, HealthSummaryAutomation.EXTRA_SLEEP_HOURS,
            HealthSummaryAutomation.EXTRA_RESTING_HEART_RATE, HealthSummaryAutomation.EXTRA_AVERAGE_HEART_RATE,
            HealthSummaryAutomation.EXTRA_HRV_RMSSD_MS,
        ).forEach { assertThat(b.containsKey(it)).isFalse() }
        assertThat(b.getString(HealthSummaryAutomation.EXTRA_SUMMARY_TEXT)).isEqualTo("No health data for that day.")
    }

    @Test fun presentValuesAndAppleDialogText() {
        val data = HealthData(
            date = date,
            activity = ActivityData(steps = 8000, activeCalories = 412.6, flightsClimbed = 5),
            sleep = SleepData(totalDuration = 450.minutes),
            heart = HeartData(restingHeartRate = 58.4, hrv = 42.0),
        )
        val b = HealthSummaryAutomation.toBundle(date, data)
        assertThat(b.getInt(HealthSummaryAutomation.EXTRA_STEPS)).isEqualTo(8000)
        assertThat(b.getInt(HealthSummaryAutomation.EXTRA_FLIGHTS_CLIMBED)).isEqualTo(5)
        assertThat(b.getDouble(HealthSummaryAutomation.EXTRA_SLEEP_HOURS)).isEqualTo(7.5)
        assertThat(b.getDouble(HealthSummaryAutomation.EXTRA_HRV_RMSSD_MS)).isEqualTo(42.0)
        assertThat(b.getInt(HealthSummaryAutomation.EXTRA_WORKOUT_COUNT)).isEqualTo(0)
        assertThat(b.getString(HealthSummaryAutomation.EXTRA_SUMMARY_TEXT))
            .isEqualTo("8000 steps, 413 active kcal, 7h 30m sleep, 58 bpm resting HR.")
    }

    @Test fun dateParsing() {
        assertThat(HealthSummaryAutomation.parseDate("2026-12-21")).isEqualTo(date)
        assertThat(HealthSummaryAutomation.parseDate("21/12/2026")).isNull()
        assertThat(HealthSummaryAutomation.parseDate(null)).isNull()
    }

    private class FakeRepo(
        var permitted: Boolean,
        val fetch: ((LocalDate) -> HealthData)? = null,
    ) : com.healthmd.domain.repository.HealthRepository {
        var fetchedDates: List<LocalDate>? = null
        var granular: Boolean? = null
        override suspend fun fetchHealthData(date: LocalDate) = HealthData(date = date)
        override suspend fun resolveCaptureContext(
            zoneId: java.time.ZoneId,
            sleepDayAttributionOverride: com.healthmd.domain.model.SleepDayAttributionOverride,
        ): com.healthmd.domain.model.AndroidCaptureContext = throw UnsupportedOperationException()
        override suspend fun fetchHealthDataRange(
            dates: List<LocalDate>,
            dataTypes: com.healthmd.domain.model.DataTypeSelection,
            includeGranularData: Boolean,
            zoneId: java.time.ZoneId,
            pinnedCalendarDays: Boolean,
            sleepDayAttributionOverride: com.healthmd.domain.model.SleepDayAttributionOverride,
            detail: com.healthmd.domain.model.ExportDetailSelection,
        ): List<HealthData> {
            fetchedDates = dates
            granular = includeGranularData
            fetch?.let { return dates.map(it) }
            return dates.map { HealthData(date = it, activity = ActivityData(steps = 100)) }
        }
        override suspend fun isAvailable() = true
        override suspend fun hasPermissions() = permitted
        override suspend fun hasHistoricalReadPermission() = true
        override suspend fun hasBackgroundReadPermission() = true
        override suspend fun getEarliestDataDate(): LocalDate? = null
        override fun isBeforeFirstUnlock() = false
    }

    private val today = LocalDate.of(2026, 12, 22)

    @Test fun permissionDeniedIsCanceledWithAccessDeniedAndNoRead() = kotlinx.coroutines.runBlocking<Unit> {
        val repo = FakeRepo(permitted = false)
        val r = HealthSummaryAutomation.resolve(repo, "2026-12-21", today, accessEnabled = true)
        assertThat(r.code).isEqualTo(android.app.Activity.RESULT_CANCELED)
        assertThat(r.message).isEqualTo(AutomationReceiver.PROTOCOL_HEALTH_PERMISSIONS_MISSING)
        assertThat(r.extras.getString(AutomationReceiver.EXTRA_FAILURE_REASON)).isEqualTo("ACCESS_DENIED")
        assertThat(repo.fetchedDates).isNull()
    }

    @Test fun accessOffIsCanceledWithoutReadingOrValidating() = kotlinx.coroutines.runBlocking<Unit> {
        val repo = FakeRepo(permitted = true)
        for (date in listOf("2026-12-21", null, "yesterday")) {
            val r = HealthSummaryAutomation.resolve(repo, date, today, accessEnabled = false)
            assertThat(r.code).isEqualTo(android.app.Activity.RESULT_CANCELED)
            assertThat(r.extras.getString(AutomationReceiver.EXTRA_FAILURE_REASON))
                .isEqualTo(HealthSummaryAutomation.FAILURE_REASON_ACCESS_DISABLED)
            assertThat(r.extras.containsKey(HealthSummaryAutomation.EXTRA_SUMMARY_DATE)).isFalse()
        }
        assertThat(repo.fetchedDates).isNull()
    }

    @Test fun malformedDateIsInvalidInputAndNoRead() = kotlinx.coroutines.runBlocking<Unit> {
        val repo = FakeRepo(permitted = true)
        val r = HealthSummaryAutomation.resolve(repo, "yesterday", today, accessEnabled = true)
        assertThat(r.code).isEqualTo(AutomationReceiver.RESULT_INVALID_INPUT)
        assertThat(r.message).isEqualTo("Invalid date")
        assertThat(repo.fetchedDates).isNull()
    }

    @Test fun omittedDateDefaultsToTodayAtSummaryDetail() = kotlinx.coroutines.runBlocking<Unit> {
        val repo = FakeRepo(permitted = true)
        val r = HealthSummaryAutomation.resolve(repo, null, today, accessEnabled = true)
        assertThat(r.code).isEqualTo(AutomationReceiver.RESULT_SUCCESS)
        assertThat(repo.fetchedDates).containsExactly(today)
        assertThat(repo.granular).isFalse()
        assertThat(r.message).isEqualTo("100 steps.")
        assertThat(r.extras.getString(HealthSummaryAutomation.EXTRA_SUMMARY_DATE)).isEqualTo("2026-12-22")
        assertThat(r.extras.containsKey(HealthSummaryAutomation.EXTRA_ACTIVE_CALORIES_KCAL)).isFalse()
    }

    @Test fun explicitDateIsUsed() = kotlinx.coroutines.runBlocking<Unit> {
        val repo = FakeRepo(permitted = true)
        HealthSummaryAutomation.resolve(repo, "2026-12-21", today, accessEnabled = true)
        assertThat(repo.fetchedDates).containsExactly(date)
    }

    private suspend fun resolveFailing(error: Exception) =
        HealthSummaryAutomation.resolve(FakeRepo(true) { throw error }, "2026-12-21", today, accessEnabled = true)

    private fun assertFailure(r: HealthSummaryAutomation.Result, code: Int, reason: String) {
        assertThat(r.code).isEqualTo(code)
        assertThat(r.extras.keySet()).containsExactly(AutomationReceiver.EXTRA_FAILURE_REASON)
        assertThat(r.extras.getString(AutomationReceiver.EXTRA_FAILURE_REASON)).isEqualTo(reason)
    }

    @Test fun backgroundReadDeniedIsCanceledWithReason() = kotlinx.coroutines.runBlocking<Unit> {
        assertFailure(
            resolveFailing(SecurityException(
                // Health Connect's own text on API 35.
                "com.healthmd.androidmust be in foreground to call aggregate method: uid 10215 does not have " +
                    "android.permission.health.READ_HEALTH_DATA_IN_BACKGROUND.",
            )),
            AutomationReceiver.RESULT_CANCELED, "BACKGROUND_PERMISSION_DENIED",
        )
    }

    @Test fun typeOrHistoryPermissionDeniedDuringReadIsCanceledWithReason() = kotlinx.coroutines.runBlocking<Unit> {
        listOf("Caller doesn't have android.permission.health.READ_STEPSto read to record typeclass StepsRecord", "history access denied").forEach {
            assertFailure(resolveFailing(SecurityException(it)), AutomationReceiver.RESULT_CANCELED, "ACCESS_DENIED")
        }
    }

    @Test fun otherReadFailuresCarryAReason() = kotlinx.coroutines.runBlocking<Unit> {
        assertFailure(resolveFailing(IllegalStateException("Too many requests")), AutomationReceiver.RESULT_FAILURE, "RATE_LIMITED")
        assertFailure(resolveFailing(IllegalStateException("boom")), AutomationReceiver.RESULT_FAILURE, "UNKNOWN")
    }

    private fun merged(succeeded: List<String>, vararg failures: ProviderFailureProvenance) = HealthDataMerger.mergeAllConnected(
        date = date,
        attemptedProviderIds = (succeeded + failures.map { it.providerId }),
        successfulData = succeeded.map { HealthDataMerger.ProviderData(it, HealthData(date = date)) },
        failures = failures.toList(),
    )

    @Test fun allConnectedSourcesFailingIsNotAnEmptyDay() = kotlinx.coroutines.runBlocking<Unit> {
        val denied = ProviderFailureProvenance("health_connect", "fetchHealthDataRange", "SecurityException", "background read denied")
        val offline = ProviderFailureProvenance("fitbit", "fetchHealthDataRange", "IOException", "offline")
        suspend fun run(data: HealthData) =
            HealthSummaryAutomation.resolve(FakeRepo(true) { data }, "2026-12-21", today, accessEnabled = true)

        assertFailure(run(merged(emptyList(), offline, denied)), AutomationReceiver.RESULT_CANCELED, "BACKGROUND_PERMISSION_DENIED")
        assertFailure(run(merged(emptyList(), offline)), AutomationReceiver.RESULT_FAILURE, "UNKNOWN")
        // One provider answered: a real, if empty, day.
        assertThat(run(merged(listOf("fitbit"), denied)).code).isEqualTo(AutomationReceiver.RESULT_SUCCESS)
    }
}
