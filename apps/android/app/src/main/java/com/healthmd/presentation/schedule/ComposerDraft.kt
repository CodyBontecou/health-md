package com.healthmd.presentation.schedule

import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthMetrics
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/**
 * The composer's staged choices (iOS `ComposerDraft`): field checks and the daily-note switch,
 * applied on top of the SAVED settings so a page saved meanwhile is never undone. Choices made
 * on their own pages save there.
 */
data class ComposerDraft(
    /** Field checks keyed by metric ID. */
    val fields: Map<String, Boolean> = emptyMap(),
    val note: Boolean? = null,
) {
    val isEmpty: Boolean get() = fields.isEmpty() && note == null

    fun applyTo(saved: ExportSettings): ExportSettings {
        var selection = saved.metricSelection
        fields.forEach { (id, enabled) ->
            if (selection.isEnabled(id) != enabled) selection = selection.toggle(id)
        }
        return saved.copy(
            metricSelection = selection,
            dailyNoteInjection = note?.let { saved.dailyNoteInjection.copy(enabled = it) } ?: saved.dailyNoteInjection,
        )
    }

    /** A second toggle back to the saved value unstages the choice. */
    fun toggleField(metricId: String, saved: ExportSettings): ComposerDraft {
        val wasOn = saved.metricSelection.isEnabled(metricId)
        val next = !(fields[metricId] ?: wasOn)
        return copy(fields = if (next == wasOn) fields - metricId else fields + (metricId to next))
    }

    fun toggleNote(saved: ExportSettings): ComposerDraft {
        val wasOn = saved.dailyNoteInjection.enabled
        val next = !(note ?: wasOn)
        return copy(note = if (next == wasOn) null else next)
    }
}

/** Bounded editor comparison with output copy supplied by native localization. */
internal data class ComposerDraftComparison(val request: String, val expected: String) {
    companion object {
        fun project(
            before: ComposerDraft,
            after: ComposerDraft,
            metricId: String?,
            saved: ExportSettings,
        ): ComposerDraftComparison? {
            if (before.fields.size > 512 || after.fields.size > 512) return null
            val keys = (before.fields.keys + listOfNotNull(metricId)).sorted()
            if (!keys.containsAll(after.fields.keys)) return null

            fun fields(draft: ComposerDraft) = JsonArray(keys.mapIndexedNotNull { key, id ->
                draft.fields[id]?.let { enabled ->
                    JsonArray(listOf(JsonPrimitive(key), JsonPrimitive(enabled)))
                }
            })
            val action = metricId?.let { JsonPrimitive(keys.indexOf(it)) } ?: JsonNull
            val savedChoice = metricId?.let(saved.metricSelection::isEnabled) ?: saved.dailyNoteInjection.enabled
            val request = JsonArray(listOf(
                fields(before), before.note?.let(::JsonPrimitive) ?: JsonNull, action, JsonPrimitive(savedChoice),
            )).toString()
            val expected = JsonArray(listOf(
                fields(after), after.note?.let(::JsonPrimitive) ?: JsonNull, JsonPrimitive(after.isEmpty),
            )).toString()
            return bounded(request, expected)
        }

        fun projectApplication(
            draft: ComposerDraft,
            saved: ExportSettings,
            effective: ExportSettings,
        ): ComposerDraftComparison? {
            if (draft.isEmpty || draft.fields.size > 512) return null
            val keys = draft.fields.keys.sorted()
            val supported = HealthMetrics.allMetrics.mapTo(mutableSetOf()) { it.id }
            val staged = JsonArray(keys.mapIndexed { index, id ->
                JsonArray(listOf(JsonPrimitive(index), JsonPrimitive(draft.fields.getValue(id))))
            })
            val current = JsonArray(keys.mapIndexed { index, id ->
                JsonArray(listOf(JsonPrimitive(index), JsonPrimitive(saved.metricSelection.isEnabled(id)), JsonPrimitive(id in supported)))
            })
            val applied = JsonArray(keys.mapIndexed { index, id ->
                JsonArray(listOf(JsonPrimitive(index), JsonPrimitive(effective.metricSelection.isEnabled(id))))
            })
            val request = JsonArray(listOf(
                JsonPrimitive("apply"), staged, draft.note?.let(::JsonPrimitive) ?: JsonNull, current,
                JsonArray(listOf(JsonPrimitive(saved.dailyNoteInjection.enabled), JsonNull)),
            )).toString()
            val expected = JsonArray(listOf(
                applied, JsonArray(listOf(JsonPrimitive(effective.dailyNoteInjection.enabled), JsonNull)),
            )).toString()
            return bounded(request, expected)
        }

        fun projectOutput(
            metricCount: Int,
            availableMetricCount: Int,
            formats: List<ExportFormat>,
            formatLabels: Map<ExportFormat, String>,
            noteEnabled: Boolean,
            metrics: String,
            noteUpdate: String,
            noteLeave: String,
            nativeOutput: List<String?>,
            summary: Boolean = false,
        ): ComposerDraftComparison? {
            if (!summary && formats.isEmpty()) return null
            val rows = formats.map { format ->
                val label = formatLabels[format] ?: return null
                JsonArray(listOf(JsonPrimitive(format.name.lowercase()), JsonPrimitive(label)))
            }
            val request = JsonArray(listOf(
                JsonPrimitive(if (summary) "summary-output" else "output"),
                JsonPrimitive(metricCount), JsonPrimitive(availableMetricCount), JsonArray(rows),
                JsonPrimitive(noteEnabled), JsonPrimitive(metrics), JsonPrimitive(noteUpdate), JsonPrimitive(noteLeave),
            )).toString()
            val expected = JsonArray(nativeOutput.map { it?.let(::JsonPrimitive) ?: JsonNull }).toString()
            return bounded(request, expected)
        }

        fun projectRange(
            lookbackDays: Int?,
            todayRefreshEnabled: Boolean,
            scheduleEnabled: Boolean,
            displayedDays: Int,
            summary: Boolean = false,
            displayedToday: Boolean = false,
        ): ComposerDraftComparison? {
            val request = JsonArray(listOf(
                JsonPrimitive(if (summary) "summary-range" else "range"),
                JsonPrimitive("android"), lookbackDays?.let(::JsonPrimitive) ?: JsonNull,
                JsonPrimitive(todayRefreshEnabled), JsonPrimitive(scheduleEnabled),
            )).toString()
            val kind = when {
                displayedToday -> "today"
                displayedDays > 1 -> "rolling"
                else -> "yesterday"
            }
            val expected = JsonArray(listOf(
                JsonPrimitive(kind), JsonPrimitive(displayedDays),
            )).toString()
            return bounded(request, expected)
        }

        fun projectTiming(summary: Boolean, frame: JsonArray?, native: JsonArray): ComposerDraftComparison? {
            val request = JsonArray(listOf(
                JsonPrimitive("timing"), JsonPrimitive(if (summary) "summary" else "composer"),
                JsonPrimitive("android"), frame ?: JsonNull,
            )).toString()
            return bounded(request, native.toString())
        }

        private fun bounded(request: String, expected: String): ComposerDraftComparison? =
            if (request.length <= 1024 && request.encodeToByteArray().size <= 1024) ComposerDraftComparison(request, expected) else null
    }
}
