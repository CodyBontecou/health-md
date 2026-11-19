package com.healthmd.domain.exportengine;

import android.annotation.SuppressLint;
import androidx.health.connect.client.aggregate.AggregationResult;
import androidx.health.connect.client.aggregate.AggregationResultGroupedByPeriod;
import androidx.health.connect.client.records.HeightRecord;
import androidx.health.connect.client.records.StepsRecord;
import androidx.health.connect.client.records.WeightRecord;
import java.time.LocalDateTime;
import java.util.Map;
import java.util.Set;

/** Constructs typed responses for the test-only scripted Health Connect transport. */
@SuppressLint("RestrictedApi")
final class MixedBodySdkAggregationFixture {
    private MixedBodySdkAggregationFixture() {}

    static AggregationResult steps(long count) {
        return new AggregationResult(
                Map.of(StepsRecord.COUNT_TOTAL.getMetricKey(), count), Map.of(), Set.of());
    }

    static AggregationResult bodyMean(double kilograms, double meters) {
        return new AggregationResult(
                Map.of(),
                Map.of(WeightRecord.WEIGHT_AVG.getMetricKey(), kilograms,
                        HeightRecord.HEIGHT_AVG.getMetricKey(), meters),
                Set.of());
    }

    static AggregationResultGroupedByPeriod period(
            AggregationResult result, LocalDateTime start, LocalDateTime end) {
        return new AggregationResultGroupedByPeriod(result, start, end, false);
    }
}
