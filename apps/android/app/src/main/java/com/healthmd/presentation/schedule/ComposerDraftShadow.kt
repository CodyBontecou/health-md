package com.healthmd.presentation.schedule

import android.content.Context
import android.util.Log
import com.healthmd.BuildConfig
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.domain.model.ExportSettings
import com.healthmd.testing.TestMode
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import org.json.JSONArray
import org.json.JSONObject

/** Compares editor choices in the isolated synthetic host without participating in apply or save. */
internal class ComposerDraftShadow(private val context: Context, private val scope: CoroutineScope) {
    enum class Phase(val label: String) {
        TOGGLE("toggle"), PREVIEW("preview"), SAVE("save"), OUTPUT("output"), RANGE("range"), SUMMARY_RANGE("summary-range"),
        TIMING("timing"), SUMMARY_TIMING("summary-timing"), SCHEDULE_EDIT("schedule-edit"),
        CLOCK_EDIT("schedule-clock-edit"),
        WEEKDAY_EDIT("schedule-weekday-edit"),
        TODAY_EDIT("schedule-today-edit"),
    }

    val enabled: Boolean get() = BuildConfig.COMPOSER_DRAFT_SHADOW && TestMode.isActive

    private val comparisons = mutableMapOf<Phase, Job>()

    fun observeToggle(before: ComposerDraft, after: ComposerDraft, metricId: String?, saved: ExportSettings) =
        observe(Phase.TOGGLE) { ComposerDraftComparison.project(before, after, metricId, saved) }

    fun observeApplication(draft: ComposerDraft, saved: ExportSettings, effective: ExportSettings, phase: Phase) =
        observe(phase) { ComposerDraftComparison.projectApplication(draft, saved, effective) }

    fun observeOutput(comparison: ComposerDraftComparison) = observe(Phase.OUTPUT) { comparison }

    fun observeRange(comparison: ComposerDraftComparison) = observe(Phase.RANGE) { comparison }

    fun observeSummaryRange(comparison: ComposerDraftComparison) = observe(Phase.SUMMARY_RANGE) { comparison }

    fun observeTiming(comparison: ComposerDraftComparison, summary: Boolean) =
        observe(if (summary) Phase.SUMMARY_TIMING else Phase.TIMING) { comparison }

    fun observeScheduleEdit(
        before: ScheduledProfileEntry,
        after: ScheduledProfileEntry,
        selectedBefore: ProfileScheduleFrequency,
        selectedAfter: ProfileScheduleFrequency,
        action: List<Any>,
    ) = observe(Phase.SCHEDULE_EDIT) {
        fun frame(entry: ScheduledProfileEntry, cadence: Any, selection: ProfileScheduleFrequency) =
            JSONArray(listOf(cadence, entry.cadenceValue, entry.cadenceUnit.name.lowercase(),
                entry.anchorEpochDay, entry.lookbackDays, selection.name.lowercase()))
        val actionFrame = JSONArray(action)
        val request = JSONArray(listOf("schedule-edit", "android", frame(before, JSONObject.NULL, selectedBefore), actionFrame))
        val expected = frame(after, ProfileScheduleFrequency.of(after).name.lowercase(), selectedAfter)
        ComposerDraftComparison(request.toString(), expected.toString())
    }

    fun observeTodayEdit(before: ScheduledProfileEntry, after: ScheduledProfileEntry, action: String, value: Any) =
        observe(Phase.TODAY_EDIT) {
            val request = JSONArray(listOf("schedule-today-edit", before.todayPolicyFrame(), JSONArray(listOf(action, value))))
            ComposerDraftComparison(request.toString(), after.todayPolicyFrame().toString())
        }

    fun observeClockEdit(before: ScheduledProfileEntry, after: ScheduledProfileEntry, hour: Int, minute: Int) =
        observe(Phase.CLOCK_EDIT) {
            val request = JSONArray(listOf(
                "schedule-clock-edit", JSONArray(listOf(before.hour, before.minute)), JSONArray(listOf(hour, minute)),
            ))
            val expected = JSONArray(listOf(after.hour, after.minute))
            ComposerDraftComparison(request.toString(), expected.toString())
        }

    fun observeWeekdayEdit(before: ScheduledProfileEntry, after: ScheduledProfileEntry, selected: ProfileScheduleFrequency, weekday: Int) =
        observe(Phase.WEEKDAY_EDIT) {
            val request = JSONArray(listOf("schedule-weekday-edit", JSONArray(listOf(selected.name.lowercase(), before.weekdayIso)), weekday))
            val expected = JSONArray(listOf(ProfileScheduleFrequency.of(after).name.lowercase(), after.weekdayIso))
            ComposerDraftComparison(request.toString(), expected.toString())
        }

    private inline fun observe(phase: Phase, project: () -> ComposerDraftComparison?) {
        if (!enabled || comparisons[phase]?.isActive == true) return
        val comparison = project() ?: return
        comparisons[phase] = scope.launch {
            val result = try {
                runInterruptible(Dispatchers.IO) {
                    HealthMdDailyShadowHost.forComposerDraftComparison(context).use { host ->
                        val reply = JSONObject(host.execute(comparison.request, ""))
                        when {
                            !reply.getBoolean("ok") -> "rejected"
                            reply.getJSONArray("result").toString() == JSONArray(comparison.expected).toString() -> "matched"
                            else -> "mismatch"
                        }
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                "unavailable"
            } catch (_: LinkageError) {
                "unavailable"
            }
            Log.d("ComposerDraftShadow", if (phase == Phase.TOGGLE) result else "${phase.label}:$result")
        }
    }
}

internal fun ScheduledProfileEntry.todayPolicyFrame() =
    JSONArray(listOf(todayRefreshEnabled, todayRefreshMinutes, JSONObject.NULL))
