package com.healthmd.automation

import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.model.ActivityData
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HeartData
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

    @Test fun permissionFailureContract() {
        assertThat(AutomationReceiver.RESULT_CANCELED).isEqualTo(android.app.Activity.RESULT_CANCELED)
        assertThat(AutomationReceiver.ACTION_GET_HEALTH_SUMMARY)
            .isEqualTo("com.healthmd.android.action.GET_HEALTH_SUMMARY")
    }
}
