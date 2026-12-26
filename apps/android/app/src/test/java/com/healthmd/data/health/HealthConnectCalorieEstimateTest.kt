package com.healthmd.data.health

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.aggregate.AggregationResult
import androidx.health.connect.client.aggregate.AggregationResultGroupedByPeriod
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.BasalMetabolicRateRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.response.ReadRecordsResponse
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Power
import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.HealthData
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.io.IOException
import java.time.LocalDate
import java.time.Period
import java.time.ZoneId
import kotlinx.coroutines.test.runTest
import org.junit.Test

/**
 * Health Connect returns about 1,564 kcal of total calories for every day, even with no records at
 * all. Those days must read as empty, or setup spends the one free export on notes with no data.
 */
class HealthConnectCalorieEstimateTest {
    private val day = LocalDate.of(2026, 12, 18)
    private val next = day.plusDays(1)
    private val zone = ZoneId.systemDefault()
    private val estimate = Energy.kilocalories(1_564.5)

    private suspend fun fetch(
        steps: Long? = null,
        records: List<Record> = emptyList(),
        readFailure: Exception? = null,
    ): List<HealthData> {
        val features = mockk<HealthConnectFeatures>()
        every { features.getFeatureStatus(any()) } returns HealthConnectFeatures.FEATURE_STATUS_UNAVAILABLE
        val stepResult = mockk<AggregationResult>()
        every { stepResult[StepsRecord.COUNT_TOTAL] } returns steps
        val activity = mockk<AggregationResult>(relaxed = true)
        every { activity[any<androidx.health.connect.client.aggregate.AggregateMetric<Any>>()] } answers {
            if (firstArg<Any>() == TotalCaloriesBurnedRecord.ENERGY_TOTAL) estimate else null
        }
        val client = mockk<HealthConnectClient>()
        every { client.features } returns features
        coEvery { client.aggregate(any<AggregateRequest>()) } returns stepResult
        coEvery { client.aggregateGroupByPeriod(any<AggregateGroupByPeriodRequest>()) } returns listOf(day, next).map {
            AggregationResultGroupedByPeriod(activity, it.atStartOfDay(), it.atStartOfDay().plus(Period.ofDays(1)))
        }
        coEvery { client.readRecords(any<ReadRecordsRequest<Record>>()) } answers {
            val type = firstArg<ReadRecordsRequest<*>>().recordType
            if (readFailure != null && type == TotalCaloriesBurnedRecord::class) throw readFailure
            ReadRecordsResponse(records.filter { type.isInstance(it) }, null)
        }
        return HealthConnectManager(mockk<Context>(relaxed = true), client).fetchHealthDataRange(
            dates = listOf(day, next),
            selection = DataTypeSelection().deselectAll().copy(activity = true),
            includeGranularData = false,
        )
    }

    @Test
    fun daysWithOnlyHealthConnectsEstimateAreEmpty() = runTest {
        assertThat(fetch().map { it.hasAnyData }).containsExactly(false, false)
    }

    @Test
    fun aDayWithOtherDataKeepsTheTotal() = runTest {
        val days = fetch(steps = 4_200)
        assertThat(days.map { it.activity.totalCalories }).containsExactly(1_564.5, 1_564.5)
        assertThat(days.map { it.activity.steps }).containsExactly(4_200, 4_200)
    }

    @Test
    fun aRecordedTotalKeepsOnlyTheDaysItCovers() = runTest {
        val start = day.atTime(9, 0).atZone(zone).toInstant()
        val recorded = TotalCaloriesBurnedRecord(
            start, null, start.plusSeconds(3_600), null, Energy.kilocalories(300.0), Metadata.manualEntry(),
        )
        assertThat(fetch(records = listOf(recorded)).map { it.hasAnyData }).containsExactly(true, false).inOrder()
    }

    @Test
    fun aRecordedBasalRateKeepsItsDay() = runTest {
        val recorded = BasalMetabolicRateRecord(
            next.atTime(9, 0).atZone(zone).toInstant(), null, Power.kilocaloriesPerDay(1_500.0), Metadata.manualEntry(),
        )
        assertThat(fetch(records = listOf(recorded)).map { it.hasAnyData }).containsExactly(false, true).inOrder()
    }

    @Test
    fun aFailedCheckKeepsWhatHealthConnectReported() = runTest {
        assertThat(fetch(readFailure = IOException("busy")).map { it.hasAnyData }).containsExactly(true, true)
    }

    @Test
    fun anUnreadableCalorieTypeCountsAsNotRecorded() = runTest {
        assertThat(fetch(readFailure = SecurityException("not granted")).map { it.hasAnyData }).containsExactly(false, false)
    }
}
