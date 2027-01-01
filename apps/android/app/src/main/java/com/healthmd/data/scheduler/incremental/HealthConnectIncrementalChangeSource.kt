package com.healthmd.data.scheduler.incremental

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.changes.DeletionChange
import androidx.health.connect.client.changes.UpsertionChange
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.BasalMetabolicRateRecord
import androidx.health.connect.client.records.CyclingPedalingCadenceRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ElevationGainedRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.PlannedExerciseSessionRecord
import androidx.health.connect.client.records.PowerRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.SpeedRecord
import androidx.health.connect.client.records.StepsCadenceRecord
import androidx.health.connect.client.records.WheelchairPushesRecord
import androidx.health.connect.client.request.ChangesTokenRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import com.healthmd.data.health.HealthCategoryPermissions
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.accessCategories
import com.healthmd.rawexport.HealthConnectRecordCatalog
import com.healthmd.rawexport.HealthConnectRecordDescriptor
import com.healthmd.rawexport.RawHealthConnectMapper
import com.healthmd.testing.TestMode
import dagger.hilt.android.qualifiers.ApplicationContext
import java.time.Duration
import java.time.Instant
import javax.inject.Inject

/** Health Connect could not say what changed, so the run must export its whole window. */
class IncrementalChangesUnavailableException(message: String) : Exception(message)

/** Where a run learns which records changed since its saved tokens. */
interface IncrementalHealthChangeSource {
    /**
     * One entry per record type the selection exports. A type without a usable token is read from
     * [windowStart] on and reported with [IncrementalTypeChanges.startedWithoutToken].
     */
    suspend fun changes(
        selection: DataTypeSelection,
        tokens: Map<String, String>,
        windowStart: Instant,
    ): List<IncrementalTypeChanges>
}

/** Health Connect changes tokens, one per record type. */
class HealthConnectIncrementalChangeSource internal constructor(
    private val context: Context,
    sharedClient: HealthConnectClient?,
) : IncrementalHealthChangeSource {
    @Inject
    constructor(@ApplicationContext context: Context) : this(context, null)

    private val client by lazy { sharedClient ?: HealthConnectClient.getOrCreate(context) }

    override suspend fun changes(
        selection: DataTypeSelection,
        tokens: Map<String, String>,
        windowStart: Instant,
    ): List<IncrementalTypeChanges> {
        if (TestMode.isActive) throw IncrementalChangesUnavailableException("UI test mode has no Health Connect records.")
        val granted = client.permissionController.getGrantedPermissions()
        val types = recordTypes(selection).filter { it.readPermission in granted && isAvailable(it) }
        if (types.isEmpty()) throw IncrementalChangesUnavailableException("No exported record type can report changes.")
        return types.map { type -> tokens[type.wireType]?.let { delta(type, it) } ?: baseline(type, windowStart) }
    }

    /** Null when the token expired. */
    private suspend fun delta(type: HealthConnectRecordDescriptor<out Record>, savedToken: String): IncrementalTypeChanges? {
        // Changes arrive in order; only a record's last state counts.
        val upserted = linkedMapOf<String, IncrementalRecordChange>()
        val deleted = linkedSetOf<String>()
        var token = savedToken
        do {
            val page = client.getChanges(token)
            if (page.changesTokenExpired) return null
            for (change in page.changes) {
                when (change) {
                    is UpsertionChange -> change.record.toChange().let {
                        upserted[it.recordId] = it
                        deleted -= it.recordId
                    }
                    is DeletionChange -> {
                        upserted -= change.recordId
                        deleted += change.recordId
                    }
                }
            }
            token = page.nextChangesToken
        } while (page.hasMore)
        return IncrementalTypeChanges(type.wireType, false, upserted.values.toList(), deleted, token)
    }

    private suspend fun baseline(
        type: HealthConnectRecordDescriptor<out Record>,
        windowStart: Instant,
    ): IncrementalTypeChanges {
        // Before the read: a record added in between is then reported twice rather than missed.
        val token = client.getChangesToken(ChangesTokenRequest(setOf(type.recordClass)))
        val records = mutableListOf<IncrementalRecordChange>()
        // A day early, for records that reach into the window.
        val range = TimeRangeFilter.after(windowStart.minus(Duration.ofDays(1)))
        var page: String? = null
        do {
            val response = client.readRecords(
                ReadRecordsRequest(recordType = type.recordClass, timeRangeFilter = range, pageToken = page),
            )
            response.records.mapTo(records) { it.toChange() }
            page = response.pageToken
        } while (!page.isNullOrEmpty())
        return IncrementalTypeChanges(type.wireType, true, records, emptySet(), token)
    }

    private fun isAvailable(type: HealthConnectRecordDescriptor<out Record>): Boolean {
        val gate = type.featureGate ?: return true
        return client.features.getFeatureStatus(gate.feature) == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
    }

    companion object {
        /**
         * The time a record's export days come from. A sleep journal day runs from noon to noon, or
         * owns the sessions that end on it, so a session counts from the noon before it to its end
         * inclusive: that covers the day either setting files it under. 13 hours, for clock changes.
         */
        internal fun Record.toChange(): IncrementalRecordChange {
            val (start, end) = RawHealthConnectMapper.interval(this)
            return if (this is SleepSessionRecord) {
                IncrementalRecordChange(metadata.id, start.minus(Duration.ofHours(13)), end.plusMillis(1))
            } else {
                IncrementalRecordChange(metadata.id, start, end)
            }
        }

        /** Every record type `HealthConnectManager` reads for [selection]. */
        internal fun recordTypes(selection: DataTypeSelection): List<HealthConnectRecordDescriptor<out Record>> {
            val permissions = selection.accessCategories()
                .flatMapTo(hashSetOf()) { HealthCategoryPermissions.declared(it) }
            val extra = buildSet {
                // Calorie totals include basal energy, and days are checked against these records.
                if (selection.activity) addAll(listOf(BasalMetabolicRateRecord::class, WheelchairPushesRecord::class))
                // Activity, heart and mobility values are also derived from workouts.
                if (selection.activity || selection.heart || selection.mobility) add(ExerciseSessionRecord::class)
                if (selection.workouts) {
                    addAll(
                        listOf(
                            DistanceRecord::class, ActiveCaloriesBurnedRecord::class, HeartRateRecord::class,
                            SpeedRecord::class, CyclingPedalingCadenceRecord::class, StepsCadenceRecord::class,
                            PowerRecord::class, ElevationGainedRecord::class,
                        ),
                    )
                }
                if (selection.plannedWorkouts) add(PlannedExerciseSessionRecord::class)
            }
            return HealthConnectRecordCatalog.records.filter {
                it.changeEligible && (it.readPermission in permissions || it.recordClass in extra)
            }
        }
    }
}
