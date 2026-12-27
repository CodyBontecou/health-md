package com.healthmd.domain.model

import kotlinx.serialization.Serializable
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.util.UUID
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

internal fun deterministicRecordId(kind: String, vararg identityParts: Any?): String {
    val name = buildString {
        append("healthmd:")
        append(kind)
        identityParts.forEach { part ->
            append('\u001f')
            append(part?.toString().orEmpty())
        }
    }
    return UUID.nameUUIDFromBytes(name.toByteArray(StandardCharsets.UTF_8)).toString()
}

// MARK: - Exact source fidelity

/** Exact source instant. [offset] is null when the source did not supply one; it is never inferred. */
@Serializable
data class ExactSourceTimestamp(
    val epochSecond: Long,
    val nano: Int,
    val offset: String? = null,
) {
    fun instant(): Instant = Instant.ofEpochSecond(epochSecond, nano.toLong())

    /** Machine-readable ISO-8601, preserving the source offset when one was supplied. */
    fun toIso8601(): String = offset?.let { instant().atOffset(ZoneOffset.of(it)).toString() }
        ?: instant().toString()

    companion object {
        fun from(instant: Instant, offset: ZoneOffset? = null): ExactSourceTimestamp =
            ExactSourceTimestamp(instant.epochSecond, instant.nano, offset?.id)
    }
}

/** Stable source identity. Synthetic IDs are deterministic and always explicitly marked. */
@Serializable
data class ExactSourceIdentity(
    val nativeId: String? = null,
    val clientRecordId: String? = null,
    val clientRecordVersion: Long? = null,
    val origin: String? = null,
    val lastModified: ExactSourceTimestamp? = null,
    val syntheticId: String? = null,
    val isSynthetic: Boolean = false,
)

// MARK: - Granular Sample Types

@Serializable
data class TimestampedSample(
    @Serializable(with = LocalDateTimeSerializer::class)
    val time: LocalDateTime,
    val value: Double,
    val source: String? = null,
    val metadata: Map<String, String> = emptyMap(),
    val context: Map<String, String> = emptyMap(),
    val exactTime: ExactSourceTimestamp? = null,
    /** Present when this sample represents an interval (for example StepsRecord). */
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class SleepStageEntry(
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    val stage: String, // "deep", "rem", "light", "awake", "sleeping"
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class BloodPressureSample(
    @Serializable(with = LocalDateTimeSerializer::class)
    val time: LocalDateTime,
    val systolic: Double,
    val diastolic: Double,
    val measurementLocation: String? = null,
    val bodyPosition: String? = null,
    val source: String? = null,
    val metadata: Map<String, String> = emptyMap(),
    val exactTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class SleepSessionEntry(
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    val title: String? = null,
    val notes: String? = null,
    val source: String? = null,
    val metadata: Map<String, String> = emptyMap(),
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class ActivityIntensityEntry(
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    @Serializable(with = DurationSerializer::class)
    val duration: Duration,
    val intensity: String,
    val source: String? = null,
    val metadata: Map<String, String> = emptyMap(),
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class NutritionMealEntry(
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    val name: String? = null,
    val mealType: String? = null,
    val dietaryEnergy: Double? = null,
    val energyFromFat: Double? = null,
    val protein: Double? = null,
    val carbohydrates: Double? = null,
    val fat: Double? = null,
    val source: String? = null,
    val metadata: Map<String, String> = emptyMap(),
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

// MARK: - Sleep Data

@Serializable
data class SleepData(
    @Serializable(with = DurationSerializer::class)
    val totalDuration: Duration = Duration.ZERO,
    @Serializable(with = DurationSerializer::class)
    val deepSleep: Duration = Duration.ZERO,
    @Serializable(with = DurationSerializer::class)
    val remSleep: Duration = Duration.ZERO,
    @Serializable(with = DurationSerializer::class)
    val lightSleep: Duration = Duration.ZERO,
    @Serializable(with = DurationSerializer::class)
    val awakeTime: Duration = Duration.ZERO,
    @Serializable(with = DurationSerializer::class)
    val inBedTime: Duration = Duration.ZERO,
    val stages: List<SleepStageEntry> = emptyList(),
    val sessions: List<SleepSessionEntry> = emptyList(),
    /** Optional: start of the first sleep interval (bedtime). Populated by HealthConnectManager. */
    @Serializable(with = LocalDateTimeSerializer::class)
    val sessionStart: LocalDateTime? = null,
    /** Optional: end of the last sleep interval (wake time). Populated by HealthConnectManager. */
    @Serializable(with = LocalDateTimeSerializer::class)
    val sessionEnd: LocalDateTime? = null,
) {
    val hasData: Boolean
        get() = totalDuration > Duration.ZERO || deepSleep > Duration.ZERO ||
                remSleep > Duration.ZERO || lightSleep > Duration.ZERO ||
                awakeTime > Duration.ZERO || inBedTime > Duration.ZERO ||
                stages.isNotEmpty() || sessions.isNotEmpty() || sessionStart != null || sessionEnd != null
}

// MARK: - Activity Data

@Serializable
data class ActivityData(
    val steps: Int? = null,
    val activeCalories: Double? = null,
    val totalCalories: Double? = null,
    val exerciseMinutes: Double? = null,
    val flightsClimbed: Int? = null,
    val walkingRunningDistance: Double? = null, // meters
    val basalEnergyBurned: Double? = null,
    val cyclingDistance: Double? = null, // meters
    val elevationGained: Double? = null, // meters
    val wheelchairPushes: Int? = null,
    val swimmingDistance: Double? = null, // meters, correlated from swimming sessions
    val swimmingStrokes: Int? = null, // Health Connect segment repetitions when present
    val wheelchairDistance: Double? = null, // meters, correlated from wheelchair sessions
    val downhillSnowSportsDistance: Double? = null, // meters, correlated from snow-sport sessions
    val moderateActivityMinutes: Double? = null,
    val vigorousActivityMinutes: Double? = null,
    val activityIntensityMinutes: Int? = null,
    val stepSamples: List<TimestampedSample> = emptyList(),
    val activityIntensityEntries: List<ActivityIntensityEntry> = emptyList(),
    // android-analytical-v7 interval arrays: one entry per Health Connect record, start-owned.
    val activeCaloriesSamples: List<TimestampedSample> = emptyList(), // kcal
    val totalCaloriesSamples: List<TimestampedSample> = emptyList(), // kcal
    val distanceSamples: List<TimestampedSample> = emptyList(), // meters
    val floorsSamples: List<TimestampedSample> = emptyList(), // floors
    val elevationSamples: List<TimestampedSample> = emptyList(), // meters
) {
    /** True when any v7 expansion array is present. */
    val hasDetailExpansion: Boolean
        get() = activeCaloriesSamples.isNotEmpty() || totalCaloriesSamples.isNotEmpty() ||
            distanceSamples.isNotEmpty() || floorsSamples.isNotEmpty() || elevationSamples.isNotEmpty()

    val hasData: Boolean
        get() = steps != null || activeCalories != null || totalCalories != null ||
                exerciseMinutes != null || flightsClimbed != null ||
                walkingRunningDistance != null || basalEnergyBurned != null ||
                cyclingDistance != null || elevationGained != null ||
                wheelchairPushes != null || swimmingDistance != null ||
                swimmingStrokes != null || wheelchairDistance != null ||
                downhillSnowSportsDistance != null || moderateActivityMinutes != null ||
                vigorousActivityMinutes != null || activityIntensityMinutes != null ||
                stepSamples.isNotEmpty() || activityIntensityEntries.isNotEmpty() ||
                hasDetailExpansion
}

// MARK: - Heart Data

@Serializable
data class HeartData(
    val restingHeartRate: Double? = null,
    val averageHeartRate: Double? = null,
    val walkingHeartRateAverage: Double? = null,
    val hrv: Double? = null, // milliseconds (RMSSD on Android)
    val heartRateMin: Double? = null,
    val heartRateMax: Double? = null,
    val samples: List<TimestampedSample> = emptyList(),
    val hrvSamples: List<TimestampedSample> = emptyList(),
) {
    val hasData: Boolean
        get() = restingHeartRate != null || averageHeartRate != null || walkingHeartRateAverage != null ||
                hrv != null || heartRateMin != null || heartRateMax != null ||
                samples.isNotEmpty() || hrvSamples.isNotEmpty()
}

// MARK: - Vitals Data

@Serializable
data class VitalsData(
    // Respiratory Rate
    val respiratoryRateAvg: Double? = null,
    val respiratoryRateMin: Double? = null,
    val respiratoryRateMax: Double? = null,
    // Blood Oxygen / SpO2
    val bloodOxygenAvg: Double? = null, // percentage (0-1)
    val bloodOxygenMin: Double? = null,
    val bloodOxygenMax: Double? = null,
    // Body Temperature
    val bodyTemperatureAvg: Double? = null, // Celsius
    val bodyTemperatureMin: Double? = null,
    val bodyTemperatureMax: Double? = null,
    // Blood Pressure
    val bloodPressureSystolicAvg: Double? = null,
    val bloodPressureSystolicMin: Double? = null,
    val bloodPressureSystolicMax: Double? = null,
    val bloodPressureDiastolicAvg: Double? = null,
    val bloodPressureDiastolicMin: Double? = null,
    val bloodPressureDiastolicMax: Double? = null,
    // Blood Glucose
    val bloodGlucoseAvg: Double? = null, // mg/dL
    val bloodGlucoseMin: Double? = null,
    val bloodGlucoseMax: Double? = null,
    // Basal Body Temperature
    val basalBodyTemperature: Double? = null, // Celsius
    // Skin Temperature
    val skinTemperatureDelta: Double? = null, // Celsius (delta from baseline)
    val skinTemperatureBaseline: Double? = null, // Celsius
    // Granular samples
    val bloodOxygenSamples: List<TimestampedSample> = emptyList(),
    val bloodPressureSamples: List<BloodPressureSample> = emptyList(),
    val bloodGlucoseSamples: List<TimestampedSample> = emptyList(),
    val respiratoryRateSamples: List<TimestampedSample> = emptyList(),
    val bodyTemperatureSamples: List<TimestampedSample> = emptyList(),
    val basalBodyTemperatureSamples: List<TimestampedSample> = emptyList(),
    val skinTemperatureDeltas: List<TimestampedSample> = emptyList(),
) {
    val hasData: Boolean
        get() = respiratoryRateAvg != null || bloodOxygenAvg != null ||
                bodyTemperatureAvg != null || bloodPressureSystolicAvg != null ||
                bloodPressureDiastolicAvg != null || bloodGlucoseAvg != null ||
                basalBodyTemperature != null || skinTemperatureDelta != null ||
                skinTemperatureBaseline != null || bloodOxygenSamples.isNotEmpty() ||
                bloodPressureSamples.isNotEmpty() || bloodGlucoseSamples.isNotEmpty() ||
                respiratoryRateSamples.isNotEmpty() || bodyTemperatureSamples.isNotEmpty() ||
                basalBodyTemperatureSamples.isNotEmpty() || skinTemperatureDeltas.isNotEmpty()
}

// MARK: - Body Data

@Serializable
data class BodyData(
    val weight: Double? = null, // kg
    val bodyFatPercentage: Double? = null, // fraction (0-1)
    val height: Double? = null, // meters
    val bmi: Double? = null,
    val leanBodyMass: Double? = null, // kg
    val bodyWaterMass: Double? = null, // kg
    val boneMass: Double? = null, // kg
    // android-analytical-v7 instantaneous records: one entry per Health Connect record.
    val weightSamples: List<TimestampedSample> = emptyList(), // kg
    val heightSamples: List<TimestampedSample> = emptyList(), // meters
    val bodyFatSamples: List<TimestampedSample> = emptyList(), // fraction (0-1)
    val leanBodyMassSamples: List<TimestampedSample> = emptyList(), // kg
    val boneMassSamples: List<TimestampedSample> = emptyList(), // kg
    val bodyWaterMassSamples: List<TimestampedSample> = emptyList(), // kg
) {
    /** True when any v7 expansion array is present. */
    val hasDetailExpansion: Boolean
        get() = weightSamples.isNotEmpty() || heightSamples.isNotEmpty() || bodyFatSamples.isNotEmpty() ||
            leanBodyMassSamples.isNotEmpty() || boneMassSamples.isNotEmpty() || bodyWaterMassSamples.isNotEmpty()

    val hasData: Boolean
        get() = weight != null || bodyFatPercentage != null || height != null ||
                bmi != null || leanBodyMass != null || bodyWaterMass != null ||
                boneMass != null || hasDetailExpansion
}

// MARK: - Nutrition Data

@Serializable
data class NutritionData(
    val dietaryEnergy: Double? = null, // kcal
    val protein: Double? = null, // grams
    val carbohydrates: Double? = null, // grams
    val fat: Double? = null, // grams
    val fiber: Double? = null, // grams
    val sugar: Double? = null, // grams
    val sodium: Double? = null, // mg
    val water: Double? = null, // liters
    val caffeine: Double? = null, // mg
    val cholesterol: Double? = null, // mg
    val saturatedFat: Double? = null, // grams
    val monounsaturatedFat: Double? = null, // grams
    val polyunsaturatedFat: Double? = null, // grams
    val unsaturatedFat: Double? = null, // grams
    val transFat: Double? = null, // grams
    val potassium: Double? = null, // mg
    val calcium: Double? = null, // mg
    val iron: Double? = null, // mg
    val magnesium: Double? = null, // mg
    val zinc: Double? = null, // mg
    val phosphorus: Double? = null, // mg
    val iodine: Double? = null, // micrograms
    val selenium: Double? = null, // micrograms
    val copper: Double? = null, // mg
    val manganese: Double? = null, // mg
    val chromium: Double? = null, // micrograms
    val molybdenum: Double? = null, // micrograms
    val chloride: Double? = null, // mg
    val vitaminA: Double? = null, // micrograms
    val vitaminB6: Double? = null, // mg
    val vitaminB12: Double? = null, // micrograms
    val vitaminC: Double? = null, // mg
    val vitaminD: Double? = null, // micrograms
    val vitaminE: Double? = null, // mg
    val vitaminK: Double? = null, // micrograms
    val thiamin: Double? = null, // mg
    val riboflavin: Double? = null, // mg
    val niacin: Double? = null, // mg
    val folate: Double? = null, // micrograms
    val folicAcid: Double? = null, // micrograms
    val pantothenicAcid: Double? = null, // mg
    val biotin: Double? = null, // micrograms
    val energyFromFat: Double? = null, // kcal
    val meals: List<NutritionMealEntry> = emptyList(),
    /** android-analytical-v7: one interval entry per HydrationRecord, liters, start-owned. */
    val hydrationSamples: List<TimestampedSample> = emptyList(),
) {
    val hasData: Boolean
        get() = dietaryEnergy != null || protein != null || carbohydrates != null ||
                fat != null || fiber != null || sugar != null || sodium != null ||
                water != null || caffeine != null || cholesterol != null || saturatedFat != null ||
                monounsaturatedFat != null || polyunsaturatedFat != null || unsaturatedFat != null ||
                transFat != null || potassium != null || calcium != null || iron != null ||
                magnesium != null || zinc != null || phosphorus != null || iodine != null ||
                selenium != null || copper != null || manganese != null || chromium != null ||
                molybdenum != null || chloride != null || vitaminA != null || vitaminB6 != null ||
                vitaminB12 != null || vitaminC != null || vitaminD != null || vitaminE != null ||
                vitaminK != null || thiamin != null || riboflavin != null || niacin != null ||
                folate != null || folicAcid != null || pantothenicAcid != null || biotin != null ||
                energyFromFat != null || meals.isNotEmpty() || hydrationSamples.isNotEmpty()
}

// MARK: - Mobility Data

@Serializable
data class MobilityData(
    val walkingSpeed: Double? = null, // m/s
    val vo2Max: Double? = null, // mL/kg/min
    val cyclingCadenceAvg: Double? = null, // rpm
    val cyclingCadenceMax: Double? = null, // rpm
    val stepsCadenceAvg: Double? = null, // steps/min
    val stepsCadenceMax: Double? = null, // steps/min
    val powerAvg: Double? = null, // watts
    val powerMax: Double? = null, // watts
    val runningSpeed: Double? = null, // m/s, correlated from running sessions
    val runningPowerAvg: Double? = null, // watts, correlated from running sessions
    val runningPowerMax: Double? = null, // watts, correlated from running sessions
    val vo2MaxMeasurementMethod: String? = null,
) {
    val hasData: Boolean
        get() = walkingSpeed != null || vo2Max != null || cyclingCadenceAvg != null ||
                cyclingCadenceMax != null || stepsCadenceAvg != null || stepsCadenceMax != null ||
                powerAvg != null || powerMax != null ||
                runningSpeed != null || runningPowerAvg != null || runningPowerMax != null ||
                vo2MaxMeasurementMethod != null
}

// MARK: - Reproductive Health Data

@Serializable
data class MenstruationPeriodEntry(
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    @Serializable(with = DurationSerializer::class)
    val duration: Duration,
    val source: String? = null,
    val metadata: Map<String, String> = emptyMap(),
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class ReproductiveHealthData(
    val menstrualFlow: String? = null, // light, medium, heavy
    val cervicalMucusAppearance: String? = null,
    val cervicalMucusSensation: String? = null,
    val ovulationTestResult: String? = null, // positive, high, negative, inconclusive
    val intermenstrualBleeding: Boolean = false,
    val sexualActivityRecorded: Boolean = false,
    val sexualActivityProtectionUsed: String? = null, // protected, unprotected
    val menstruationPeriodCount: Int? = null,
    @Serializable(with = DurationSerializer::class)
    val menstruationPeriodDuration: Duration = Duration.ZERO,
    val menstruationPeriods: List<MenstruationPeriodEntry> = emptyList(),
) {
    val hasData: Boolean
        get() = menstrualFlow != null || cervicalMucusAppearance != null ||
                cervicalMucusSensation != null || ovulationTestResult != null ||
                intermenstrualBleeding || sexualActivityRecorded ||
                menstruationPeriodCount != null || menstruationPeriodDuration > Duration.ZERO ||
                menstruationPeriods.isNotEmpty()
}

// MARK: - Mindfulness Data

@Serializable
data class MindfulnessSessionEntry(
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    val sessionType: String? = null,
    val title: String? = null,
    val notes: String? = null,
    val source: String? = null,
    val metadata: Map<String, String> = emptyMap(),
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class MindfulnessData(
    val mindfulnessMinutes: Double? = null,
    /** Count of distinct mindfulness sessions recorded (null = not available from Health Connect). */
    val mindfulSessions: Int? = null,
    val sessions: List<MindfulnessSessionEntry> = emptyList(),
) {
    val hasData: Boolean
        get() = mindfulnessMinutes != null || mindfulSessions != null || sessions.isNotEmpty()
}

// MARK: - Workout Type

@Serializable
enum class WorkoutType {
    RUNNING,
    WALKING,
    CYCLING,
    SWIMMING,
    HIKING,
    YOGA,
    STRENGTH_TRAINING,
    CORE_TRAINING,
    HIIT,
    ELLIPTICAL,
    ROWING,
    STAIR_CLIMBING,
    PILATES,
    DANCE,
    COOLDOWN,
    MIXED_CARDIO,
    PICKLEBALL,
    TENNIS,
    BADMINTON,
    TABLE_TENNIS,
    GOLF,
    SOCCER,
    BASKETBALL,
    BASEBALL,
    SOFTBALL,
    VOLLEYBALL,
    AMERICAN_FOOTBALL,
    RUGBY,
    HOCKEY,
    LACROSSE,
    SKATING,
    SNOW_SPORTS,
    WATER_SPORTS,
    WHEELCHAIR,
    MARTIAL_ARTS,
    BOXING,
    KICKBOXING,
    WRESTLING,
    CLIMBING,
    JUMP_ROPE,
    FLEXIBILITY,
    OTHER,
}

// MARK: - Workout Data

@Serializable
data class WorkoutLapData(
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    val length: Double? = null, // meters
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class WorkoutSegmentData(
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    val type: String,
    val repetitions: Int? = null,
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class WorkoutSplitData(
    val index: Int,
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    @Serializable(with = DurationSerializer::class)
    val duration: Duration,
    val distance: Double? = null, // meters
    val averageHeartRate: Double? = null,
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
data class WorkoutRoutePointData(
    @Serializable(with = LocalDateTimeSerializer::class)
    val time: LocalDateTime,
    val latitude: Double,
    val longitude: Double,
    val altitude: Double? = null, // meters
    val horizontalAccuracy: Double? = null, // meters
    val verticalAccuracy: Double? = null, // meters
    val exactTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

@Serializable
enum class WorkoutRouteAccess {
    DATA,
    CONSENT_REQUIRED,
    NO_DATA,
}

@Serializable
data class WorkoutData(
    val workoutType: WorkoutType,
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime? = null,
    val isIndoor: Boolean? = null,
    val metadata: Map<String, String> = emptyMap(),
    @Serializable(with = DurationSerializer::class)
    val duration: Duration,
    val id: String = deterministicRecordId(
        "workout",
        workoutType.name,
        startTime,
        endTime,
        duration.inWholeMilliseconds,
    ),
    val calories: Double? = null,
    val distance: Double? = null, // meters
    val elevationGained: Double? = null, // meters
    val elevationLoss: Double? = null, // meters
    val averageHeartRate: Double? = null,
    val heartRateMin: Double? = null,
    val heartRateMax: Double? = null,
    val averageSpeed: Double? = null, // m/s
    val maxSpeed: Double? = null, // m/s
    val averagePaceSecondsPerKm: Double? = null,
    val cyclingCadenceAvg: Double? = null, // rpm
    val cyclingCadenceMax: Double? = null, // rpm
    val stepsCadenceAvg: Double? = null, // steps/min
    val stepsCadenceMax: Double? = null, // steps/min
    val powerAvg: Double? = null, // watts
    val powerMax: Double? = null, // watts
    val laps: List<WorkoutLapData> = emptyList(),
    val segments: List<WorkoutSegmentData> = emptyList(),
    val splits: List<WorkoutSplitData> = emptyList(),
    val routeAccess: WorkoutRouteAccess = WorkoutRouteAccess.NO_DATA,
    val route: List<WorkoutRoutePointData> = emptyList(),
    val heartRateSamples: List<TimestampedSample> = emptyList(),
    val speedSamples: List<TimestampedSample> = emptyList(),
    val cyclingCadenceSamples: List<TimestampedSample> = emptyList(),
    val stepsCadenceSamples: List<TimestampedSample> = emptyList(),
    val powerSamples: List<TimestampedSample> = emptyList(),
    val elevationSamples: List<TimestampedSample> = emptyList(),
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
    /** Provider-native source IDs used for already-correlated distance/calorie/sample details. */
    val correlatedSourceIds: Map<String, List<String>> = emptyMap(),
)

// MARK: - Planned Workouts

@Serializable
data class PlannedExerciseData(
    val workoutType: WorkoutType,
    @Serializable(with = LocalDateTimeSerializer::class)
    val startTime: LocalDateTime,
    @Serializable(with = LocalDateTimeSerializer::class)
    val endTime: LocalDateTime,
    @Serializable(with = DurationSerializer::class)
    val duration: Duration,
    val hasExplicitTime: Boolean,
    val exerciseTypeRaw: Int,
    val id: String = deterministicRecordId(
        "planned_workout",
        workoutType.name,
        startTime,
        endTime,
        exerciseTypeRaw,
    ),
    val completedExerciseSessionId: String? = null,
    val title: String? = null,
    val notes: String? = null,
    val blockCount: Int = 0,
    val stepCount: Int = 0,
    val blockDescriptions: List<String> = emptyList(),
    val metadata: Map<String, String> = emptyMap(),
    val exactStartTime: ExactSourceTimestamp? = null,
    val exactEndTime: ExactSourceTimestamp? = null,
    val identity: ExactSourceIdentity? = null,
)

// MARK: - Personal Health Record / FHIR

@Serializable
data class MedicalResourceData(
    val type: String,
    val typeRaw: Int,
    val dataSourceId: String,
    val medicalResourceId: String,
    val fhirVersion: String,
    val fhirResourceType: String,
    val fhirResourceTypeRaw: Int,
    val fhirResourceId: String,
    val fhirResourceJson: String,
)

@Serializable
data class MedicalResourcesData(
    val resources: List<MedicalResourceData> = emptyList(),
    val countsByType: Map<String, Int> = emptyMap(),
) {
    val hasData: Boolean get() = resources.isNotEmpty() || countsByType.isNotEmpty()
}

// MARK: - Compatibility merge provenance

@Serializable
data class ProviderFailureProvenance(
    val providerId: String,
    val operation: String,
    val errorType: String,
    val message: String? = null,
)

@Serializable
data class CategoryMergeProvenance(
    val category: String,
    val chosenProviderId: String? = null,
    val omittedOverlappingProviderIds: List<String> = emptyList(),
)

@Serializable
data class WorkoutDetailSourceProvenance(
    val workoutId: String,
    val sourceIdsByDetail: Map<String, List<String>>,
)

@Serializable
data class WorkoutSourceProvenance(
    val workoutId: String,
    val providerId: String,
    val providerWorkoutId: String,
)

@Serializable
data class WorkoutDedupeDecisionProvenance(
    val keptProviderId: String,
    val keptWorkoutId: String,
    val omittedProviderId: String,
    val omittedWorkoutId: String,
    /** provider_qualified_id or cross_provider_semantic_fingerprint */
    val reason: String,
)

@Serializable
data class CompatibilityProvenance(
    val providerIdsAttempted: List<String>,
    val providerIdsSucceeded: List<String> = emptyList(),
    val providerFailures: List<ProviderFailureProvenance> = emptyList(),
    val categorySelections: List<CategoryMergeProvenance> = emptyList(),
    val workoutDetailSources: List<WorkoutDetailSourceProvenance> = emptyList(),
    val workoutSources: List<WorkoutSourceProvenance> = emptyList(),
    val workoutDedupeDecisions: List<WorkoutDedupeDecisionProvenance> = emptyList(),
    val mergePolicyId: String,
)

// MARK: - Complete Health Data

@Serializable
data class HealthData(
    @Serializable(with = LocalDateSerializer::class)
    val date: LocalDate,
    val sleep: SleepData = SleepData(),
    val activity: ActivityData = ActivityData(),
    val heart: HeartData = HeartData(),
    val vitals: VitalsData = VitalsData(),
    val body: BodyData = BodyData(),
    val nutrition: NutritionData = NutritionData(),
    val mobility: MobilityData = MobilityData(),
    val reproductiveHealth: ReproductiveHealthData = ReproductiveHealthData(),
    val mindfulness: MindfulnessData = MindfulnessData(),
    val workouts: List<WorkoutData> = emptyList(),
    val plannedWorkouts: List<PlannedExerciseData> = emptyList(),
    val medicalResources: MedicalResourcesData = MedicalResourcesData(),
    /** Present only for all-connected reads; raw snapshot code never constructs this model. */
    val compatibilityProvenance: CompatibilityProvenance? = null,
) {
    val hasAnyData: Boolean
        get() = sleep.hasData || activity.hasData || heart.hasData || vitals.hasData ||
                body.hasData || nutrition.hasData || mobility.hasData || workouts.isNotEmpty() ||
                reproductiveHealth.hasData || mindfulness.hasData || plannedWorkouts.isNotEmpty() ||
                medicalResources.hasData

    /** Nothing but total/basal calories, which Health Connect estimates even without any records. */
    val hasOnlyCalorieEstimates: Boolean
        get() = hasAnyData &&
            !copy(activity = activity.copy(totalCalories = null, basalEnergyBurned = null)).hasAnyData

    fun filtered(selection: DataTypeSelection): HealthData = copy(
        sleep = if (selection.sleep) sleep else SleepData(),
        activity = if (selection.activity) activity else ActivityData(),
        heart = if (selection.heart) heart else HeartData(),
        vitals = if (selection.vitals) vitals else VitalsData(),
        body = if (selection.body) body else BodyData(),
        nutrition = if (selection.nutrition) nutrition else NutritionData(),
        mobility = if (selection.mobility) mobility else MobilityData(),
        reproductiveHealth = if (selection.reproductiveHealth) reproductiveHealth else ReproductiveHealthData(),
        mindfulness = if (selection.mindfulness) mindfulness else MindfulnessData(),
        workouts = if (selection.workouts) workouts else emptyList(),
        plannedWorkouts = if (selection.plannedWorkouts) plannedWorkouts else emptyList(),
        medicalResources = if (selection.medicalResources) medicalResources else MedicalResourcesData(),
    )

    /**
     * Applies the per-metric picker state to the already-fetched HealthData tree.
     *
     * Health Connect is fetched by broad record/category for efficiency, then this method removes
     * individual disabled metrics before any exporter, Daily Note Injection, or Individual Entry
     * Tracking sees the data. That keeps every output format aligned to the same metric selection.
     */
    fun filtered(selection: MetricSelectionState, captureContext: AndroidCaptureContext? = null): HealthData {
        val wakeDate = captureContext?.sleepDayAttribution == SleepDayAttribution.MORNING_ENDS
        require(!wakeDate || captureContext?.exportProfileID == "android-sleep-v6") {
            "wake-date filtering requires versioned capture authority"
        }
        fun enabled(metricId: String): Boolean = selection.isEnabled(metricId)

        val filteredSleep = SleepData(
            totalDuration = if (enabled("sleep_total")) sleep.totalDuration else Duration.ZERO,
            deepSleep = if (enabled("sleep_deep")) sleep.deepSleep else Duration.ZERO,
            remSleep = if (enabled("sleep_rem")) sleep.remSleep else Duration.ZERO,
            lightSleep = if (enabled("sleep_light")) sleep.lightSleep else Duration.ZERO,
            awakeTime = if (enabled("sleep_awake")) sleep.awakeTime else Duration.ZERO,
            inBedTime = if (enabled("sleep_in_bed")) sleep.inBedTime else Duration.ZERO,
            stages = sleep.stages.filter { stage ->
                when (stage.stage.lowercase()) {
                    "deep" -> enabled("sleep_deep")
                    "rem" -> enabled("sleep_rem")
                    "light", "core" -> enabled("sleep_light")
                    "sleeping" -> enabled(if (wakeDate) "sleep_total" else "sleep_light")
                    "awake", "wake" -> enabled("sleep_awake")
                    else -> enabled("sleep_total")
                }
            },
            sessions = if (enabled("sleep_total") || enabled("sleep_in_bed")) sleep.sessions else emptyList(),
            sessionStart = if (enabled("sleep_total") || enabled("sleep_in_bed")) sleep.sessionStart else null,
            sessionEnd = if (enabled("sleep_total") || enabled("sleep_in_bed")) sleep.sessionEnd else null,
        )

        val filteredActivity = ActivityData(
            steps = activity.steps.takeIf { enabled("steps") },
            activeCalories = activity.activeCalories.takeIf { enabled("active_calories") },
            totalCalories = activity.totalCalories.takeIf { enabled("total_calories") },
            exerciseMinutes = activity.exerciseMinutes.takeIf { enabled("exercise_minutes") },
            flightsClimbed = activity.flightsClimbed.takeIf { enabled("flights_climbed") },
            walkingRunningDistance = activity.walkingRunningDistance.takeIf { enabled("distance") },
            basalEnergyBurned = activity.basalEnergyBurned.takeIf { enabled("basal_calories") },
            cyclingDistance = activity.cyclingDistance.takeIf { enabled("cycling_distance") },
            elevationGained = activity.elevationGained.takeIf { enabled("elevation_gained") },
            wheelchairPushes = activity.wheelchairPushes.takeIf { enabled("wheelchair_pushes") },
            swimmingDistance = activity.swimmingDistance.takeIf { enabled("swimming_distance") },
            swimmingStrokes = activity.swimmingStrokes.takeIf { enabled("swimming_strokes") },
            wheelchairDistance = activity.wheelchairDistance.takeIf { enabled("wheelchair_distance") },
            downhillSnowSportsDistance = activity.downhillSnowSportsDistance.takeIf { enabled("downhill_snow_distance") },
            moderateActivityMinutes = activity.moderateActivityMinutes.takeIf { enabled("activity_intensity_minutes") },
            vigorousActivityMinutes = activity.vigorousActivityMinutes.takeIf { enabled("activity_intensity_minutes") },
            activityIntensityMinutes = activity.activityIntensityMinutes.takeIf { enabled("activity_intensity_minutes") },
            stepSamples = if (enabled("steps")) activity.stepSamples else emptyList(),
            activityIntensityEntries = if (enabled("activity_intensity_minutes")) activity.activityIntensityEntries else emptyList(),
            activeCaloriesSamples = if (enabled("active_calories")) activity.activeCaloriesSamples else emptyList(),
            totalCaloriesSamples = if (enabled("total_calories")) activity.totalCaloriesSamples else emptyList(),
            distanceSamples = if (enabled("distance")) activity.distanceSamples else emptyList(),
            floorsSamples = if (enabled("flights_climbed")) activity.floorsSamples else emptyList(),
            elevationSamples = if (enabled("elevation_gained")) activity.elevationSamples else emptyList(),
        )

        val filteredHeart = HeartData(
            restingHeartRate = heart.restingHeartRate.takeIf { enabled("resting_hr") },
            averageHeartRate = heart.averageHeartRate.takeIf { enabled("avg_hr") },
            walkingHeartRateAverage = heart.walkingHeartRateAverage.takeIf { enabled("walking_hr") },
            hrv = heart.hrv.takeIf { enabled("hrv") },
            heartRateMin = heart.heartRateMin.takeIf { enabled("min_hr") },
            heartRateMax = heart.heartRateMax.takeIf { enabled("max_hr") },
            samples = if (enabled("avg_hr") || enabled("min_hr") || enabled("max_hr") || enabled("walking_hr")) heart.samples else emptyList(),
            hrvSamples = if (enabled("hrv")) heart.hrvSamples else emptyList(),
        )

        val includeBloodPressureSamples = enabled("bp_systolic") && enabled("bp_diastolic")
        val filteredVitals = VitalsData(
            respiratoryRateAvg = vitals.respiratoryRateAvg.takeIf { enabled("respiratory_rate") },
            respiratoryRateMin = vitals.respiratoryRateMin.takeIf { enabled("respiratory_rate") },
            respiratoryRateMax = vitals.respiratoryRateMax.takeIf { enabled("respiratory_rate") },
            bloodOxygenAvg = vitals.bloodOxygenAvg.takeIf { enabled("blood_oxygen") },
            bloodOxygenMin = vitals.bloodOxygenMin.takeIf { enabled("blood_oxygen") },
            bloodOxygenMax = vitals.bloodOxygenMax.takeIf { enabled("blood_oxygen") },
            bodyTemperatureAvg = vitals.bodyTemperatureAvg.takeIf { enabled("body_temp") },
            bodyTemperatureMin = vitals.bodyTemperatureMin.takeIf { enabled("body_temp") },
            bodyTemperatureMax = vitals.bodyTemperatureMax.takeIf { enabled("body_temp") },
            bloodPressureSystolicAvg = vitals.bloodPressureSystolicAvg.takeIf { enabled("bp_systolic") },
            bloodPressureSystolicMin = vitals.bloodPressureSystolicMin.takeIf { enabled("bp_systolic") },
            bloodPressureSystolicMax = vitals.bloodPressureSystolicMax.takeIf { enabled("bp_systolic") },
            bloodPressureDiastolicAvg = vitals.bloodPressureDiastolicAvg.takeIf { enabled("bp_diastolic") },
            bloodPressureDiastolicMin = vitals.bloodPressureDiastolicMin.takeIf { enabled("bp_diastolic") },
            bloodPressureDiastolicMax = vitals.bloodPressureDiastolicMax.takeIf { enabled("bp_diastolic") },
            bloodGlucoseAvg = vitals.bloodGlucoseAvg.takeIf { enabled("blood_glucose") },
            bloodGlucoseMin = vitals.bloodGlucoseMin.takeIf { enabled("blood_glucose") },
            bloodGlucoseMax = vitals.bloodGlucoseMax.takeIf { enabled("blood_glucose") },
            basalBodyTemperature = vitals.basalBodyTemperature.takeIf { enabled("basal_body_temp") },
            skinTemperatureDelta = vitals.skinTemperatureDelta.takeIf { enabled("skin_temperature") },
            skinTemperatureBaseline = vitals.skinTemperatureBaseline.takeIf { enabled("skin_temperature") },
            bloodOxygenSamples = if (enabled("blood_oxygen")) vitals.bloodOxygenSamples else emptyList(),
            bloodPressureSamples = if (includeBloodPressureSamples) vitals.bloodPressureSamples else emptyList(),
            bloodGlucoseSamples = if (enabled("blood_glucose")) vitals.bloodGlucoseSamples else emptyList(),
            respiratoryRateSamples = if (enabled("respiratory_rate")) vitals.respiratoryRateSamples else emptyList(),
            bodyTemperatureSamples = if (enabled("body_temp")) vitals.bodyTemperatureSamples else emptyList(),
            basalBodyTemperatureSamples = if (enabled("basal_body_temp")) vitals.basalBodyTemperatureSamples else emptyList(),
            skinTemperatureDeltas = if (enabled("skin_temperature")) vitals.skinTemperatureDeltas else emptyList(),
        )

        val filteredBody = BodyData(
            weight = body.weight.takeIf { enabled("weight") },
            bodyFatPercentage = body.bodyFatPercentage.takeIf { enabled("body_fat") },
            height = body.height.takeIf { enabled("height") },
            bmi = body.bmi.takeIf { enabled("bmi") },
            leanBodyMass = body.leanBodyMass.takeIf { enabled("lean_mass") },
            bodyWaterMass = body.bodyWaterMass.takeIf { enabled("body_water_mass") },
            boneMass = body.boneMass.takeIf { enabled("bone_mass") },
            weightSamples = if (enabled("weight")) body.weightSamples else emptyList(),
            heightSamples = if (enabled("height")) body.heightSamples else emptyList(),
            bodyFatSamples = if (enabled("body_fat")) body.bodyFatSamples else emptyList(),
            leanBodyMassSamples = if (enabled("lean_mass")) body.leanBodyMassSamples else emptyList(),
            boneMassSamples = if (enabled("bone_mass")) body.boneMassSamples else emptyList(),
            bodyWaterMassSamples = if (enabled("body_water_mass")) body.bodyWaterMassSamples else emptyList(),
        )

        val filteredNutrition = NutritionData(
            dietaryEnergy = nutrition.dietaryEnergy.takeIf { enabled("dietary_energy") },
            protein = nutrition.protein.takeIf { enabled("protein") },
            carbohydrates = nutrition.carbohydrates.takeIf { enabled("carbs") },
            fat = nutrition.fat.takeIf { enabled("fat") },
            fiber = nutrition.fiber.takeIf { enabled("fiber") },
            sugar = nutrition.sugar.takeIf { enabled("sugar") },
            sodium = nutrition.sodium.takeIf { enabled("sodium") },
            water = nutrition.water.takeIf { enabled("water") },
            caffeine = nutrition.caffeine.takeIf { enabled("caffeine") },
            cholesterol = nutrition.cholesterol.takeIf { enabled("cholesterol") },
            saturatedFat = nutrition.saturatedFat.takeIf { enabled("saturated_fat") },
            monounsaturatedFat = nutrition.monounsaturatedFat.takeIf { enabled("monounsaturated_fat") },
            polyunsaturatedFat = nutrition.polyunsaturatedFat.takeIf { enabled("polyunsaturated_fat") },
            unsaturatedFat = nutrition.unsaturatedFat.takeIf { enabled("unsaturated_fat") },
            transFat = nutrition.transFat.takeIf { enabled("trans_fat") },
            potassium = nutrition.potassium.takeIf { enabled("potassium") },
            calcium = nutrition.calcium.takeIf { enabled("calcium") },
            iron = nutrition.iron.takeIf { enabled("iron") },
            magnesium = nutrition.magnesium.takeIf { enabled("magnesium") },
            zinc = nutrition.zinc.takeIf { enabled("zinc") },
            phosphorus = nutrition.phosphorus.takeIf { enabled("phosphorus") },
            iodine = nutrition.iodine.takeIf { enabled("iodine") },
            selenium = nutrition.selenium.takeIf { enabled("selenium") },
            copper = nutrition.copper.takeIf { enabled("copper") },
            manganese = nutrition.manganese.takeIf { enabled("manganese") },
            chromium = nutrition.chromium.takeIf { enabled("chromium") },
            molybdenum = nutrition.molybdenum.takeIf { enabled("molybdenum") },
            chloride = nutrition.chloride.takeIf { enabled("chloride") },
            vitaminA = nutrition.vitaminA.takeIf { enabled("vitamin_a") },
            vitaminB6 = nutrition.vitaminB6.takeIf { enabled("vitamin_b6") },
            vitaminB12 = nutrition.vitaminB12.takeIf { enabled("vitamin_b12") },
            vitaminC = nutrition.vitaminC.takeIf { enabled("vitamin_c") },
            vitaminD = nutrition.vitaminD.takeIf { enabled("vitamin_d") },
            vitaminE = nutrition.vitaminE.takeIf { enabled("vitamin_e") },
            vitaminK = nutrition.vitaminK.takeIf { enabled("vitamin_k") },
            thiamin = nutrition.thiamin.takeIf { enabled("thiamin") },
            riboflavin = nutrition.riboflavin.takeIf { enabled("riboflavin") },
            niacin = nutrition.niacin.takeIf { enabled("niacin") },
            folate = nutrition.folate.takeIf { enabled("folate") },
            folicAcid = nutrition.folicAcid.takeIf { enabled("folic_acid") },
            pantothenicAcid = nutrition.pantothenicAcid.takeIf { enabled("pantothenic_acid") },
            biotin = nutrition.biotin.takeIf { enabled("biotin") },
            energyFromFat = nutrition.energyFromFat.takeIf { enabled("energy_from_fat") },
            meals = if (enabled("nutrition_meals")) nutrition.meals else emptyList(),
            hydrationSamples = if (enabled("water")) nutrition.hydrationSamples else emptyList(),
        )

        val filteredMobility = MobilityData(
            walkingSpeed = mobility.walkingSpeed.takeIf { enabled("walking_speed") },
            vo2Max = mobility.vo2Max.takeIf { enabled("vo2_max") },
            cyclingCadenceAvg = mobility.cyclingCadenceAvg.takeIf { enabled("cycling_cadence") },
            cyclingCadenceMax = mobility.cyclingCadenceMax.takeIf { enabled("cycling_cadence") },
            stepsCadenceAvg = mobility.stepsCadenceAvg.takeIf { enabled("steps_cadence") },
            stepsCadenceMax = mobility.stepsCadenceMax.takeIf { enabled("steps_cadence") },
            powerAvg = mobility.powerAvg.takeIf { enabled("power_avg") },
            powerMax = mobility.powerMax.takeIf { enabled("power_max") },
            runningSpeed = mobility.runningSpeed.takeIf { enabled("running_speed") },
            runningPowerAvg = mobility.runningPowerAvg.takeIf { enabled("running_power") },
            runningPowerMax = mobility.runningPowerMax.takeIf { enabled("running_power") },
            vo2MaxMeasurementMethod = mobility.vo2MaxMeasurementMethod.takeIf { enabled("vo2_max") },
        )

        val filteredReproductiveHealth = ReproductiveHealthData(
            menstrualFlow = reproductiveHealth.menstrualFlow.takeIf { enabled("menstrual_flow") },
            cervicalMucusAppearance = reproductiveHealth.cervicalMucusAppearance.takeIf { enabled("cervical_mucus") },
            cervicalMucusSensation = reproductiveHealth.cervicalMucusSensation.takeIf { enabled("cervical_mucus") },
            ovulationTestResult = reproductiveHealth.ovulationTestResult.takeIf { enabled("ovulation_test") },
            intermenstrualBleeding = reproductiveHealth.intermenstrualBleeding && enabled("intermenstrual_bleeding"),
            sexualActivityRecorded = reproductiveHealth.sexualActivityRecorded && enabled("sexual_activity"),
            sexualActivityProtectionUsed = reproductiveHealth.sexualActivityProtectionUsed.takeIf { enabled("sexual_activity") },
            menstruationPeriodCount = reproductiveHealth.menstruationPeriodCount.takeIf { enabled("menstruation_periods") },
            menstruationPeriodDuration = if (enabled("menstruation_period_days")) reproductiveHealth.menstruationPeriodDuration else Duration.ZERO,
            menstruationPeriods = if (enabled("menstruation_periods") || enabled("menstruation_period_days")) reproductiveHealth.menstruationPeriods else emptyList(),
        )

        val filteredMindfulness = MindfulnessData(
            mindfulnessMinutes = mindfulness.mindfulnessMinutes.takeIf { enabled("mindful_minutes") },
            mindfulSessions = mindfulness.mindfulSessions.takeIf { enabled("mindful_minutes") || enabled("mindful_sessions") },
            sessions = if (enabled("mindful_minutes") || enabled("mindful_sessions")) mindfulness.sessions else emptyList(),
        )

        return copy(
            sleep = filteredSleep,
            activity = filteredActivity,
            heart = filteredHeart,
            vitals = filteredVitals,
            body = filteredBody,
            nutrition = filteredNutrition,
            mobility = filteredMobility,
            reproductiveHealth = filteredReproductiveHealth,
            mindfulness = filteredMindfulness,
            workouts = if (enabled("workouts")) workouts else emptyList(),
            plannedWorkouts = if (enabled("planned_workouts")) plannedWorkouts else emptyList(),
            medicalResources = if (enabled("medical_resources")) medicalResources else MedicalResourcesData(),
        )
    }
}

// MARK: - Data Type Selection

@Serializable
data class DataTypeSelection(
    val sleep: Boolean = true,
    val activity: Boolean = true,
    val heart: Boolean = true,
    val vitals: Boolean = true,
    val body: Boolean = true,
    val nutrition: Boolean = true,
    val mobility: Boolean = true,
    val reproductiveHealth: Boolean = true,
    val mindfulness: Boolean = true,
    val workouts: Boolean = true,
    val plannedWorkouts: Boolean = true,
    val medicalResources: Boolean = true,
) {
    val hasAnySelected: Boolean
        get() = sleep || activity || heart || vitals || body || nutrition ||
                mobility || workouts || reproductiveHealth || mindfulness ||
                plannedWorkouts || medicalResources

    val enabledCount: Int
        get() = listOf(sleep, activity, heart, vitals, body, nutrition, mobility, workouts,
            reproductiveHealth, mindfulness, plannedWorkouts, medicalResources).count { it }

    fun selectAll() = DataTypeSelection()

    fun deselectAll() = DataTypeSelection(
        sleep = false, activity = false, heart = false, vitals = false,
        body = false, nutrition = false, mobility = false, workouts = false,
        reproductiveHealth = false, mindfulness = false, plannedWorkouts = false, medicalResources = false,
    )
}

fun DataTypeSelection.intersect(other: DataTypeSelection): DataTypeSelection = DataTypeSelection(
    sleep = sleep && other.sleep,
    activity = activity && other.activity,
    heart = heart && other.heart,
    vitals = vitals && other.vitals,
    body = body && other.body,
    nutrition = nutrition && other.nutrition,
    mobility = mobility && other.mobility,
    reproductiveHealth = reproductiveHealth && other.reproductiveHealth,
    mindfulness = mindfulness && other.mindfulness,
    workouts = workouts && other.workouts,
    plannedWorkouts = plannedWorkouts && other.plannedWorkouts,
    medicalResources = medicalResources && other.medicalResources,
)

fun MetricSelectionState.toDataTypeSelection(): DataTypeSelection {
    fun anyEnabled(vararg metricIds: String): Boolean = metricIds.any { isEnabled(it) }

    return DataTypeSelection(
        sleep = anyEnabled(
            "sleep_total", "sleep_deep", "sleep_rem", "sleep_light", "sleep_awake", "sleep_in_bed",
        ),
        activity = anyEnabled(
            "steps", "active_calories", "total_calories", "basal_calories", "exercise_minutes",
            "flights_climbed", "distance", "cycling_distance", "elevation_gained", "wheelchair_pushes",
            "swimming_distance", "swimming_strokes", "wheelchair_distance", "downhill_snow_distance",
            "activity_intensity_minutes",
        ),
        heart = anyEnabled("resting_hr", "avg_hr", "walking_hr", "min_hr", "max_hr", "hrv"),
        vitals = anyEnabled(
            "respiratory_rate", "blood_oxygen", "body_temp", "bp_systolic", "bp_diastolic",
            "blood_glucose", "basal_body_temp", "skin_temperature",
        ),
        body = anyEnabled("weight", "height", "bmi", "body_fat", "lean_mass", "body_water_mass", "bone_mass"),
        nutrition = anyEnabled(
            "dietary_energy", "protein", "carbs", "fat", "saturated_fat", "monounsaturated_fat",
            "polyunsaturated_fat", "unsaturated_fat", "trans_fat", "fiber", "sugar", "sodium",
            "potassium", "calcium", "iron", "magnesium", "zinc", "phosphorus", "iodine", "selenium",
            "copper", "manganese", "chromium", "molybdenum", "chloride", "vitamin_a", "vitamin_b6",
            "vitamin_b12", "vitamin_c", "vitamin_d", "vitamin_e", "vitamin_k", "thiamin", "riboflavin",
            "niacin", "folate", "folic_acid", "pantothenic_acid", "biotin", "cholesterol", "water", "caffeine",
            "energy_from_fat", "nutrition_meals",
        ),
        mobility = anyEnabled("walking_speed", "vo2_max", "cycling_cadence", "steps_cadence", "power_avg", "power_max", "running_speed", "running_power"),
        reproductiveHealth = anyEnabled(
            "menstrual_flow", "cervical_mucus", "ovulation_test", "sexual_activity", "intermenstrual_bleeding",
            "menstruation_periods", "menstruation_period_days",
        ),
        mindfulness = anyEnabled("mindful_minutes", "mindful_sessions"),
        workouts = anyEnabled("workouts"),
        plannedWorkouts = anyEnabled("planned_workouts"),
        medicalResources = anyEnabled("medical_resources"),
    )
}
