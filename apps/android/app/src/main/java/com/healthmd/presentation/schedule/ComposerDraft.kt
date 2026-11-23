package com.healthmd.presentation.schedule

import com.healthmd.domain.model.ExportSettings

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
