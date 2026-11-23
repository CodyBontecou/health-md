package com.healthmd.domain.exportengine

import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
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

    internal data class ComparisonRow(
        val profileKey: Int,
        val destinationKey: Int?,
        val formats: List<FormatPaths>,
    ) {
        data class FormatPaths(val formatKey: Int, val pathKeys: List<Int>)
    }

    /** Projects one warning calculation. Zero selects the subject, and row positions stay native. */
    internal fun comparisonRows(profileId: String, identities: List<ProfilePathIdentity>): List<ComparisonRow> {
        val subjectIndex = identities.indexOfFirst { it.profileId == profileId }
        if (subjectIndex < 0) return emptyList()
        val subject = identities[subjectIndex]
        val root = subject.destinationRootKey ?: return emptyList()
        val formats = subject.settings.selectedExportFormats.toList()
        if (formats.isEmpty()) return emptyList()

        val subjectRoot = normalizedRoot(root)
        val pathKeys = mutableMapOf<String, Int>()
        return identities.mapIndexed { index, identity ->
            val profileKey = if (identity.profileId == profileId) 0 else index + 1
            if (identity.target != subject.target ||
                identity.destinationRootKey?.let(::normalizedRoot) != subjectRoot ||
                (profileKey == 0 && index != subjectIndex)
            ) {
                return@mapIndexed ComparisonRow(profileKey, null, emptyList())
            }
            val selected = identity.settings.selectedExportFormats
            val projected = formats.mapIndexedNotNull { formatKey, format ->
                if (format !in selected) return@mapIndexedNotNull null
                val keys = renderedRelativePaths(identity.settings, setOf(format))
                    .map { path -> pathKeys.getOrPut(path) { pathKeys.size } }
                ComparisonRow.FormatPaths(formatKey, keys)
            }
            ComparisonRow(profileKey, 0, projected)
        }
    }

    /** Names of other profiles whose exports write the same files, sorted for display. */
    fun overlappingProfileNames(
        profileId: String,
        identities: List<ProfilePathIdentity>,
    ): List<String> {
        val subject = identities.firstOrNull { it.profileId == profileId } ?: return emptyList()
        val subjectRoot = subject.destinationRootKey ?: return emptyList()
        if (subject.settings.selectedExportFormats.isEmpty()) return emptyList()

        val subjectPaths = renderedRelativePaths(
            settings = subject.settings,
            formats = subject.settings.selectedExportFormats,
        )

        return identities.asSequence()
            .filter { it.profileId != profileId }
            .filter { it.target == subject.target }
            .mapNotNull { other ->
                val otherRoot = other.destinationRootKey ?: return@mapNotNull null
                if (normalizedRoot(otherRoot) != normalizedRoot(subjectRoot)) return@mapNotNull null
                if (other.settings.selectedExportFormats.isEmpty()) return@mapNotNull null
                val sharedFormats = subject.settings.selectedExportFormats intersect
                    other.settings.selectedExportFormats
                if (sharedFormats.isEmpty()) return@mapNotNull null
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
        observe: ((String, List<ProfilePathIdentity>) -> Unit)? = null,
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
        val draft = identities + candidate
        val names = overlappingProfileNames(DRAFT_CANDIDATE_ID, draft)
        observe?.invoke(DRAFT_CANDIDATE_ID, draft)
        return names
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

    private fun normalizedRoot(root: String): String = root.trim().lowercase()
}
