package com.healthmd.domain.exportengine

import com.google.common.truth.Truth.assertThat
import com.healthmd.core.CoreMetricRegistryProfile
import com.healthmd.core.HealthMdCoreService
import com.healthmd.domain.model.BodyData
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.model.HealthDataFields
import com.healthmd.domain.model.HeartData
import com.healthmd.domain.model.ReproductiveHealthData
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.UnitConverter
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.VitalsData
import com.healthmd.domain.semantic.HealthMdSemanticInputAdapter
import java.io.File
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** The real shared core on the host (opt-in, like [HostCoreDailyAggregatePlannerTest]); CI runs the golden on a device. */
class HostCoreRangeSummaryPlannerTest {
    private val json = ExportSettings(
        exportFormats = setOf(ExportFormat.JSON), generateRangeSummary = true, subfolder = "health",
    )

    @Before
    fun useExplicitTaskOwnedHostCore() {
        val library = System.getenv("HEALTHMD_HOST_CORE_LIBRARY")
        assumeTrue("Host-core QA requires an explicit freshly built library", !library.isNullOrBlank())
        System.setProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", checkNotNull(library))
    }

    @Test
    fun sameDaysGiveApplesBytes() {
        val root = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
            .map { it.resolve("packages/contracts/rollup-summary/v9/fixtures") }.first(File::isDirectory)
        RangeSummaryGolden.verify { root.resolve(it).readText() }
    }

    @Test
    fun unevenDaysFollowApplesRules() = RangeSummaryGolden.verifyUnevenDays()

    @Test
    fun valuesStayCanonicalWhateverTheUserReads() = runTest {
        val day = HealthData(
            date = RangeSummaryGolden.days.first().date,
            body = BodyData(weight = 70.0, height = 1.75, bmi = 22.9, bodyFatPercentage = 0.2),
            vitals = VitalsData(bloodOxygenAvg = 0.97),
            heart = HeartData(hrv = 40.0),
            reproductiveHealth = ReproductiveHealthData(sexualActivityRecorded = true),
        )
        val imperial = json.copy(formatCustomization = FormatCustomization(unitPreference = UnitPreference.IMPERIAL))

        val metrics = RangeSummaryGolden.metrics(
            RustRangeSummaryPlanner().plan(RangeSummaryGolden.request(imperial, listOf(day))).single().content,
        )

        fun shown(key: String) = metrics.getValue(key).let {
            it.getValue("primary_value").jsonPrimitive.content to it.getValue("unit").jsonPrimitive.content
        }
        assertThat(shown("weight_kg")).isEqualTo("70" to "kg")
        assertThat(shown("height_m")).isEqualTo("1.75" to "m")
        assertThat(shown("bmi").first).isEqualTo("22.9")
        assertThat(shown("body_fat_percent")).isEqualTo("20" to "percent")
        assertThat(shown("blood_oxygen")).isEqualTo("97" to "percent")
        assertThat(shown("sexual_activity").first).isEqualTo("1")
        // Android's RMSSD never takes the place of Apple's SDNN.
        assertThat(metrics).doesNotContainKey("hrv_ms")
    }

    /** The core refuses a whole summary over one value in an unexpected unit, so check every field. */
    @Test
    fun everySharedFieldIsCapturedInApplesUnit() {
        val units = HealthMdCoreService().getMetricRegistry(CoreMetricRegistryProfile.APPLE_HEALTH_DATA_V8)
            .outputs.associate { it.key to HealthMdSemanticInputAdapter.internalUnitId(it.unit) }
        val fields = HealthDataFields.extract(
            RangeSummaryGolden.days.first(), UnitConverter(UnitPreference.METRIC), includeLegacyAndroidAliases = true,
        ).filter { it.key in units }
        assertThat(fields.size).isGreaterThan(100)

        val different = fields.filter { HealthMdSemanticInputAdapter.internalUnitId(it.unit) != units.getValue(it.key) }

        // height_m and bmi are converted in RangeSummaryDay; times and the excluded workout peaks carry none.
        assertThat(different.map { it.key }.toSet()).containsExactly("height_m", "bmi")
    }

    @Test
    fun morningEndsUsesTheWakeDateContractWithRealWorkoutExtrema() = runTest {
        val file = RustRangeSummaryPlanner().plan(
            RangeSummaryGolden.request(json.copy(organizeFormatsIntoFolders = true), attribution = SleepDayAttribution.MORNING_ENDS),
        ).single()

        assertThat(file.relativePath).isEqualTo("health/Rollups/JSON/Range/2026-07-06_to_2026-07-11.json")
        assertThat(file.content.decodeToString()).contains("\"schema_version\" : 11")
        val metrics = RangeSummaryGolden.metrics(file.content)
        fun primary(key: String) = metrics.getValue(key).getValue("primary_value").jsonPrimitive.content
        assertThat(primary("workout_max_heart_rate")).isEqualTo("175")
        assertThat(primary("workout_min_heart_rate")).isEqualTo("90")
        assertThat(primary("sleep_bedtime")).isEqualTo("22:30")
    }

    @Test
    fun nothingToSummarizeGivesNoFile() = runTest {
        val empty = HealthData(date = RangeSummaryGolden.days.first().date)
        assertThat(RustRangeSummaryPlanner().plan(RangeSummaryGolden.request(json, listOf(empty)))).isEmpty()
    }

    @Test
    fun aLongRangeIsReducedInSeveralSessions() = runTest {
        val start = RangeSummaryGolden.days.first().date
        val (short, long) = RangeSummaryGolden.days.take(2)
        val days = List(3_000) { (if (it % 2 == 0) short else long).copy(date = start.plusDays(it.toLong())) }
        val request = RangeSummaryGolden.request(json, days).copy(endDate = start.plusDays(2_999))

        val metrics = RangeSummaryGolden.metrics(RustRangeSummaryPlanner().plan(request).single().content)

        assertThat(metrics.getValue("steps").getValue("primary_value").jsonPrimitive.content).isEqualTo("17,250,000")
        // (100 × 30 min + 140 × 60 min) / 90 min, whichever session the minutes are in.
        assertThat(metrics.getValue("workout_avg_heart_rate").getValue("primary_value").jsonPrimitive.content)
            .isEqualTo("126.67")
    }
}
