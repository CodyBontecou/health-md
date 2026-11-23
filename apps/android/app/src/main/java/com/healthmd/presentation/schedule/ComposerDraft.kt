package com.healthmd.presentation.schedule

import com.healthmd.domain.model.ExportSettings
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

/** Request and expected result contain only action-local numeric keys and Boolean choices. */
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
            // Every character in the projection is ASCII. The native control frame caps at 1 KiB.
            return if (request.length <= 1024) ComposerDraftComparison(request, expected) else null
        }
    }
}
