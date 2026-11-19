package com.healthmd.domain.exportengine;

import android.health.connect.datatypes.DataOrigin;
import android.health.connect.datatypes.ExerciseSessionRecord;
import android.health.connect.datatypes.ExerciseSessionType;
import android.health.connect.datatypes.Metadata;
import androidx.health.connect.client.impl.platform.records.RecordConvertersKt;
import java.time.Instant;
import java.time.ZoneOffset;

/** Runs the pinned SDK's platform read conversion on test-owned typed records. */
final class WorkoutPlatformReadFixture {
    private WorkoutPlatformReadFixture() {}

    static androidx.health.connect.client.records.ExerciseSessionRecord running(
            Instant start, Instant end, String clientId, String id, String origin, Instant modified) {
        Metadata metadata = new Metadata.Builder()
                .setId(id)
                .setDataOrigin(new DataOrigin.Builder().setPackageName(origin).build())
                .setLastModifiedTime(modified)
                .setClientRecordId(clientId)
                .setClientRecordVersion(0L)
                .setRecordingMethod(Metadata.RECORDING_METHOD_MANUAL_ENTRY)
                .build();
        ExerciseSessionRecord record = new ExerciseSessionRecord.Builder(
                metadata, start, end, ExerciseSessionType.EXERCISE_SESSION_TYPE_RUNNING)
                .setStartZoneOffset(ZoneOffset.UTC)
                .setEndZoneOffset(ZoneOffset.UTC)
                .build();
        return (androidx.health.connect.client.records.ExerciseSessionRecord)
                RecordConvertersKt.toSdkRecord(record);
    }
}
