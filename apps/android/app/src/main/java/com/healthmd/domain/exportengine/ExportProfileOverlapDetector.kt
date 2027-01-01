package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.outputPlan
import java.time.LocalDate

/**
 * Pure multi-profile output-path collision detection (Android mirror of iOS
 * `ExportProfileOverlapDetector`).
 *
 * Profile names never appear in file paths: paths come from the bound SAF
 * folder (or the current device folder when unbound) plus the frozen
 * filename/folder templates. Two profiles that resolve the same destination
 * root and render the same relative paths for shared formats will overwrite
 * each other's files — the later run wins — so creation/edit surfaces warn
 * with the other profiles' names. Overlap is legal (updating one note from
 * two cadences); it is surfaced, never blocked.
 *
 * Rendering sample dates catches date-equivalent templates
 * ("{date}" vs "{year}-{month}-{day}") that a raw template comparison misses.
 */
object ExportProfileOverlapDetector {

    /** Synthetic identity id for live draft previews; never collides with repository UUIDs. */
    const val DRAFT_CANDIDATE_ID: String = "__draft_candidate__"

    /** Path-relevant identity of one profile. */
    data class ProfilePathIdentity(
        val profileId: String,
        val name: String,
        val target: ExportTarget,
        val settings: ExportSettings,
        /** Destination root key; null never overlaps (API endpoint targets, no folder selected). */
        val destinationRootKey: String?,
    )

    /** Dates with different month/quarter/weekday coverage keep equivalence checks honest. */
    private val SAMPLE_DATES = listOf(
        LocalDate.of(2026, 1, 1),
        LocalDate.of(2026, 7, 15),
    )

    /** Names of other profiles whose exports write the same files, sorted for display. */
    fun overlappingProfileNames(
        profileId: String,
        identities: List<ProfilePathIdentity>,
    ): List<String> {
        val subject = identities.firstOrNull { it.profileId == profileId } ?: return emptyList()
        val subjectRoot = subject.destinationRootKey ?: return emptyList()
        val subjectNotesOnly = subject.settings.outputPlan.dailyNotesOnly
        if (!subject.settings.outputPlan.hasOutput) return emptyList()

        return identities.asSequence()
            .filter { it.profileId != profileId }
            .filter { it.target == subject.target }
            .mapNotNull { other ->
                val otherRoot = other.destinationRootKey ?: return@mapNotNull null
                if (normalizedRoot(otherRoot) != normalizedRoot(subjectRoot)) return@mapNotNull null
                val otherNotesOnly = other.settings.outputPlan.dailyNotesOnly
                if (!other.settings.outputPlan.hasOutput) return@mapNotNull null
                // Daily notes only profiles write just the daily note; compare it with whatever
                // the other profile writes at that path (its own daily note or a Markdown aggregate).
                if (subjectNotesOnly || otherNotesOnly) {
                    val subjectPaths = outputPaths(subject.settings)
                    val otherPaths = outputPaths(other.settings)
                    return@mapNotNull if (subjectPaths.any { it in otherPaths }) other.name else null
                }
                // A summary-only run writes just the range summary, so it can only meet another one.
                if ((subject.settings.outputPlan.summaryOnly || other.settings.outputPlan.summaryOnly) &&
                    !subject.settings.outputPlan.archive && !other.settings.outputPlan.archive) {
                    return@mapNotNull other.name.takeIf {
                        rangeSummaryPaths(subject.settings).any { it in rangeSummaryPaths(other.settings) }
                    }
                }
                // A zip run writes one file: it can only meet another zip run's.
                val subjectZips = subject.settings.outputPlan.archive
                if (subjectZips || other.settings.outputPlan.archive) {
                    val sameZip = subjectZips && other.settings.outputPlan.archive &&
                        archivePaths(subject.settings).any { it in archivePaths(other.settings) }
                    return@mapNotNull if (sameZip) other.name else null
                }
                val sharedFormats = subject.settings.outputPlan.aggregateFormats intersect
                    other.settings.outputPlan.aggregateFormats
                if (sharedFormats.isEmpty()) return@mapNotNull null
                val subjectPaths = renderedRelativePaths(subject.settings, subject.settings.outputPlan.aggregateFormats)
                val otherPaths = renderedRelativePaths(
                    settings = other.settings,
                    formats = sharedFormats,
                )
                if (subjectPaths.any { it in otherPaths }) other.name else null
            }
            .sortedBy { it.lowercase() }
            .toList()
    }

    /**
     * Builds identities for every saved profile. [currentFolderUri] is the live device folder
     * used by unbound DEVICE_FOLDER profiles (mirroring iOS's live shared vault fallback).
     */
    fun identities(
        profiles: List<ExportProfile>,
        currentFolderUri: String?,
        currentSettings: ExportSettings,
    ): List<ProfilePathIdentity> = profiles.map { profile ->
        // Destination validation protects an actual run, but overlap inspection must not restore
        // every saved profile against the one active profile's endpoint. Scope the restore base to
        // this profile and contain malformed/mismatched snapshots to this row. An unknown snapshot
        // gets no root, so the warning never fabricates a collision from unrelated live settings.
        val profileBase = currentSettings.copy(
            exportTarget = profile.target,
            scheduledExportTarget = profile.target,
            apiEndpointUrl = profile.apiEndpointUrl ?: currentSettings.apiEndpointUrl,
        )
        val settings = AndroidExportSettingsSnapshotCodec.decodeOrNull(profile.settingsSnapshotJson)
            ?.takeIf { snapshot ->
                snapshot.exportTarget == profile.target &&
                    snapshot.scheduledExportTarget == profile.target
            }
            ?.let { snapshot -> runCatching { snapshot.restoreOnto(profileBase) }.getOrNull() }
        ProfilePathIdentity(
            profileId = profile.id,
            name = profile.name,
            target = profile.target,
            settings = settings ?: profileBase,
            destinationRootKey = settings?.let {
                destinationRootKey(
                    target = profile.target,
                    folderUri = profile.folderUri,
                    currentFolderUri = currentFolderUri,
                )
            },
        )
    }

    /**
     * Live draft overlap preview (mirror of the iOS `overlapPreviewNames` editor helper): names
     * of existing profiles whose exports would write the same files as a candidate with this
     * target, folder binding, and settings. An unbound folder candidate falls back to the live
     * device folder, matching how unbound saved profiles resolve. Callers editing an existing
     * profile pass [identities] without that profile's stored row so a draft never overlaps
     * its own previous frozen state.
     */
    fun overlapPreviewNames(
        identities: List<ProfilePathIdentity>,
        currentFolderUri: String?,
        candidateTarget: ExportTarget,
        candidateFolderUri: String?,
        candidateSettings: ExportSettings,
    ): List<String> {
        val candidate = ProfilePathIdentity(
            profileId = DRAFT_CANDIDATE_ID,
            name = "",
            target = candidateTarget,
            settings = candidateSettings,
            destinationRootKey = destinationRootKey(
                target = candidateTarget,
                folderUri = candidateFolderUri,
                currentFolderUri = currentFolderUri,
            ),
        )
        return overlappingProfileNames(DRAFT_CANDIDATE_ID, identities + candidate)
    }

    private fun destinationRootKey(
        target: ExportTarget,
        folderUri: String?,
        currentFolderUri: String?,
    ): String? = when (target) {
        ExportTarget.DEVICE_FOLDER -> (folderUri ?: currentFolderUri)?.let(::normalizedRoot)
        ExportTarget.API_ENDPOINT, ExportTarget.GOOGLE_DRIVE, ExportTarget.AGENT_DATA_GATEWAY -> null
    }

    private fun renderedRelativePaths(
        settings: ExportSettings,
        formats: Set<ExportFormat>,
    ): Set<String> = SAMPLE_DATES.flatMap { date ->
        formats.map { format -> settings.aggregateRelativePath(date, format) }
    }.toSet()

    private fun archivePaths(settings: ExportSettings): Set<String> =
        SAMPLE_DATES.map { settings.exportArchiveRelativePath(listOf(it)) }.toSet()

    private fun rangeSummaryPaths(settings: ExportSettings): Set<String> {
        val plan = settings.outputPlan
        if (!plan.rangeSummary) return emptySet()
        return plan.aggregateFormats.mapTo(mutableSetOf()) {
            settings.rangeSummaryRelativePath(SAMPLE_DATES.first(), SAMPLE_DATES.last(), it)
        }
    }

    /** Every relative path a run writes, honoring Daily notes only (daily note only, no aggregates) and zip files. */
    private fun outputPaths(settings: ExportSettings): Set<String> {
        val aggregates = if (settings.outputPlan.archive) archivePaths(settings)
            else renderedRelativePaths(settings, settings.outputPlan.aggregateFormats)
        val notes = if (settings.dailyNoteInjection.enabled) {
            SAMPLE_DATES.map { settings.dailyNoteInjection.resolvedPath(it) }.toSet()
        } else emptySet()
        return aggregates + notes
    }

    private fun normalizedRoot(root: String): String = root.trim().lowercase()
}
