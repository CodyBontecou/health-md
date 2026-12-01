package com.healthmd.domain.model

import com.google.common.truth.Truth.assertThat
import org.junit.Test

/** #546: a metric's fields are chosen with the metric, in Metrics, on the same stored switches. */
class MetricFieldChoiceTest {

    private val workoutKeys = HealthDataFields.frontmatterKeys("workouts")

    private fun config(disabledKeys: Set<String> = emptySet()) = FrontmatterConfiguration(
        fields = FrontmatterConfiguration.defaultFields.map { it.copy(isEnabled = it.originalKey !in disabledKeys) },
    )

    private fun FrontmatterConfiguration.enabledKeys(): Set<String> =
        fields.filter { it.isEnabled }.map { it.originalKey }.toSet()

    @Test
    fun aMetricHasFieldChoiceWhenItOwnsMoreThanOneFieldAlone() {
        assertThat(MetricFieldChoice.hasFieldChoice("workouts")).isTrue()
        assertThat(MetricFieldChoice.fieldKeys("workouts")).containsExactlyElementsIn(workoutKeys).inOrder()
        assertThat(MetricFieldChoice.fieldKeys("workouts")).contains("workouts")
        assertThat(MetricFieldChoice.hasFieldChoice("blood_oxygen")).isTrue()
        assertThat(MetricFieldChoice.hasFieldChoice("steps")).isFalse()
        assertThat(MetricFieldChoice.hasFieldChoice("planned_workouts")).isFalse()
        // Total Sleep owns sleep_total_hours alone; sleep_bedtime/sleep_wake are shared with In Bed Time.
        assertThat(MetricFieldChoice.hasFieldChoice("sleep_total")).isFalse()
        assertThat(MetricFieldChoice.hasFieldChoice("not_a_metric")).isFalse()
    }

    @Test
    fun onlyFieldsOfMetricsWithFieldChoiceAreChosenInMetrics() {
        workoutKeys.forEach { assertThat(MetricFieldChoice.isChosenInMetrics(it)).isTrue() }
        assertThat(MetricFieldChoice.isChosenInMetrics("blood_oxygen_max")).isTrue()
        assertThat(MetricFieldChoice.isChosenInMetrics("steps")).isFalse()
        assertThat(MetricFieldChoice.isChosenInMetrics("sleep_bedtime")).isFalse()
        assertThat(MetricFieldChoice.isChosenInMetrics("planned_workout_count")).isFalse()
        // Every chosen field belongs to the metric registry.
        HealthDataFields.allKeys.filter(MetricFieldChoice::isChosenInMetrics).forEach { key ->
            assertThat(HealthDataFields.owningMetricIds(key).any { key in MetricFieldChoice.fieldKeys(it) }).isTrue()
        }
    }

    @Test
    fun countsFieldsThatAreOnWithMissingOnesOn() {
        assertThat(MetricFieldChoice.enabledCount(config(), "workouts")).isEqualTo(workoutKeys.size to workoutKeys.size)
        val trimmed = config(disabledKeys = setOf("workout_calories", "workout_max_power", "steps"))
        assertThat(MetricFieldChoice.enabledCount(trimmed, "workouts")).isEqualTo(workoutKeys.size - 2 to workoutKeys.size)
        // An older saved list without the keys counts them on, as export does.
        assertThat(MetricFieldChoice.enabledCount(FrontmatterConfiguration(fields = emptyList()), "workouts"))
            .isEqualTo(workoutKeys.size to workoutKeys.size)
    }

    @Test
    fun aFieldSwitchChangesOnlyThatField() {
        val start = config(disabledKeys = setOf("steps"))
        val off = MetricFieldChoice.withField(start, "workouts", "workout_calories", false)
        assertThat(start.enabledKeys() - off.enabledKeys()).containsExactly("workout_calories")
        assertThat(off.enabledKeys() - start.enabledKeys()).isEmpty()
        val on = MetricFieldChoice.withField(off, "workouts", "workout_calories", true)
        assertThat(on).isEqualTo(start)
        // A key that isn't the metric's field is ignored.
        assertThat(MetricFieldChoice.withField(start, "workouts", "steps", true)).isEqualTo(start)
    }

    @Test
    fun switchingAFieldOffInAnOlderListAddsAnEntryThatIsOff() {
        val older = FrontmatterConfiguration(fields = emptyList(), keyStyle = FrontmatterKeyStyle.CAMEL_CASE)
        val off = MetricFieldChoice.withField(older, "workouts", "workout_calories", false)
        assertThat(off.fields).containsExactly(CustomFrontmatterField("workout_calories", "workoutCalories", isEnabled = false))
        assertThat(off.isFieldEnabled("workout_count")).isTrue()
        assertThat(off.outputKey("workout_calories")).isNull()
    }

    @Test
    fun allAndNoneSwitchOnlyTheMetricsFields() {
        val start = config(disabledKeys = setOf("steps", "workout_count"))
        val none = MetricFieldChoice.withAllFields(start, "workouts", false)
        assertThat(none.enabledKeys()).containsNoneIn(workoutKeys)
        assertThat(start.enabledKeys() - none.enabledKeys()).containsExactlyElementsIn(workoutKeys - "workout_count")
        val all = MetricFieldChoice.withAllFields(none, "workouts", true)
        assertThat(all.enabledKeys()).containsAtLeastElementsIn(workoutKeys)
        assertThat(all.enabledKeys()).doesNotContain("steps")
    }

    @Test
    fun savedSwitchesApplyOntoTheLatestProfileWithoutUndoingOtherChanges() {
        // The page edited a copy; meanwhile the stored profile renamed a field and changed another metric.
        val edited = MetricFieldChoice.withField(config(), "workouts", "workout_max_power", false)
        val switches = MetricFieldChoice.switches(edited, "workouts")
        assertThat(switches.keys).containsExactlyElementsIn(workoutKeys)

        val latest = config(disabledKeys = setOf("blood_oxygen_max")).let { c ->
            c.copy(fields = c.fields.map { if (it.originalKey == "workout_count") it.copy(customKey = "sessions") else it })
        }
        val saved = latest.withFieldSwitches(switches)
        assertThat(saved.isFieldEnabled("workout_max_power")).isFalse()
        assertThat(saved.outputKey("workout_count")).isEqualTo("sessions")
        assertThat(saved.isFieldEnabled("blood_oxygen_max")).isFalse()
        assertThat(latest.enabledKeys() - saved.enabledKeys()).containsExactly("workout_max_power")
        // Applying the same switches again changes nothing.
        assertThat(saved.withFieldSwitches(switches)).isEqualTo(saved)
    }

    @Test
    fun turningAMetricOnStillTurnsAllOfItsFieldsOn() {
        val settings = ExportSettings(
            metricSelection = MetricSelectionState(enabledMetrics = setOf("steps")),
            formatCustomization = FormatCustomization(
                frontmatterConfig = MetricFieldChoice.withAllFields(config(), "workouts", false),
            ),
        )
        val selected = settings.withMetricSelection(settings.metricSelection.copy(enabledMetrics = setOf("steps", "workouts")))
        assertThat(MetricFieldChoice.enabledCount(selected.formatCustomization.frontmatterConfig, "workouts"))
            .isEqualTo(workoutKeys.size to workoutKeys.size)
    }

    @Test
    fun outputKeyIsTheRenameOrTheKeyStyle() {
        val renamed = config().let { c ->
            c.copy(fields = c.fields.map { if (it.originalKey == "workout_minutes") it.copy(customKey = "training_min") else it })
        }
        assertThat(MetricFieldChoice.outputKey(renamed, "workout_minutes")).isEqualTo("training_min")
        assertThat(MetricFieldChoice.outputKey(renamed, "workout_count")).isEqualTo("workout_count")
        val camel = FrontmatterConfiguration(fields = emptyList(), keyStyle = FrontmatterKeyStyle.CAMEL_CASE)
        assertThat(MetricFieldChoice.outputKey(camel, "workout_count")).isEqualTo("workoutCount")
    }
}
