package com.healthmd.presentation.schedule

import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import com.healthmd.domain.model.outputPlan
import com.healthmd.R
import com.healthmd.rawexport.ExportMode
import com.healthmd.presentation.export.ExportTypeChoice
import com.healthmd.presentation.export.RawSnapshotConfiguration
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.model.APIExportEndpoint
import com.healthmd.domain.model.AgentDataGatewayEndpoint
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.withMetricSelection
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.MetricFieldChoice
import com.healthmd.domain.model.withFieldSwitches
import com.healthmd.domain.model.RawSnapshotSettings
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.presentation.common.LocalConfigurationProtection
import com.healthmd.presentation.common.SecondaryButton
import com.healthmd.presentation.common.SubScreen
import com.healthmd.presentation.endpoints.APIEndpointSheet
import com.healthmd.presentation.endpoints.APIEndpointsViewModel
import com.healthmd.presentation.endpoints.SavedEndpointsPicker
import com.healthmd.presentation.export.ExportProfileEditorDraft
import com.healthmd.presentation.export.ExportProfilesViewModel
import com.healthmd.presentation.i18n.localizedDisplayName
import com.healthmd.presentation.metrics.MetricFieldsScreen
import com.healthmd.presentation.metrics.MetricSelectionScreen
import com.healthmd.presentation.settings.DailyNoteInjectionScreen
import com.healthmd.presentation.settings.ExportDetailOverridesSection
import com.healthmd.presentation.settings.FormatCustomizationScreen
import com.healthmd.presentation.settings.FrontmatterCustomizationScreen
import com.healthmd.presentation.settings.IndividualTrackingScreen
import com.healthmd.presentation.settings.AutomationOutputPathValidation
import com.healthmd.presentation.settings.SettingsFieldRow
import com.healthmd.presentation.settings.SettingsGroupHeading
import com.healthmd.presentation.settings.SettingsSegmentedChoice
import com.healthmd.presentation.settings.SettingsToggleRow
import com.healthmd.presentation.settings.groupRowShape
import com.healthmd.presentation.settings.settingsTextFieldColors
import com.healthmd.presentation.settings.settingsTextFieldShape
import com.healthmd.presentation.theme.GeistRadii
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors
import java.time.LocalDate
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

/** The settings pages of one automation, pushed from its detail or composer (iOS `GlassProfilePageKind`). */
enum class AutomationPage(val key: String) {
    METRICS("metrics"),
    FORMATS("formats"),
    OUTPUT("output"),
    FORMAT("format"),
    FRONTMATTER("frontmatter"),
    DAILY_NOTES("daily_notes"),
    ENTRIES("entries");

    companion object {
        fun fromKey(key: String?): AutomationPage? = entries.firstOrNull { it.key == key }
    }
}

/** Routes of an automation's own pages, beside `automation/{profileId}` (its detail). */
object AutomationRoutes {
    const val PAGE = "automation/{profileId}/page/{page}"
    const val SCHEDULE = "automation/{profileId}/schedule"
    /** "<Metric> fields": which of one metric's frontmatter fields are written (#546). */
    const val METRIC_FIELDS = "automation/{profileId}/fields/{metricId}"

    fun page(profileId: String, page: AutomationPage): String = "automation/$profileId/page/${page.key}"
    fun metricFields(profileId: String, metricId: String): String = "automation/$profileId/fields/$metricId"
    fun schedule(profileId: String): String = "automation/$profileId/schedule"
}

/**
 * Registers an automation's settings pages and its Schedule page. Every page edits that one
 * profile and saves as it changes, so there is no Save or Cancel (iOS `glassAutosave`).
 */
fun NavGraphBuilder.automationProfilePages(
    navController: NavController,
    sleepDayAttribution: () -> SleepDayAttribution,
    onSleepDayAttributionChanged: (SleepDayAttribution) -> Unit,
    /** Whether scheduled exports are a paid feature in this build (Play); F-Droid includes them. */
    showsScheduleAccessNote: Boolean,
    /** The connected clinic's endpoint, which the Output page never edits or deletes. */
    clinicEndpointUrl: () -> String? = { null },
    /** Shows the clinic's own page instead of [content] for the clinic-managed automation. */
    managedGuard: @Composable (profileId: String, content: @Composable () -> Unit) -> Unit = { _, content -> content() },
) {
    composable(AutomationRoutes.PAGE) { entry ->
        val profileId = entry.arguments?.getString("profileId") ?: return@composable
        val page = AutomationPage.fromKey(entry.arguments?.getString("page")) ?: return@composable
        managedGuard(profileId) { AutomationProfilePage(
            profileId = profileId,
            page = page,
            onBack = { navController.popBackStack() },
            onOpenPage = { next ->
                // These pages share a destination ID. Single-top would replace the parent
                // when opening Frontmatter, so compare arguments before pushing a child.
                val current = navController.currentBackStackEntry?.arguments
                if (current?.getString("profileId") != profileId || current.getString("page") != next.key) {
                    navController.navigate(AutomationRoutes.page(profileId, next))
                }
            },
            onOpenFields = { metricId ->
                navController.navigate(AutomationRoutes.metricFields(profileId, metricId)) { launchSingleTop = true }
            },
            sleepDayAttribution = sleepDayAttribution(),
            onSleepDayAttributionChanged = onSleepDayAttributionChanged,
            clinicEndpointUrl = clinicEndpointUrl(),
        ) }
    }
    composable(AutomationRoutes.METRIC_FIELDS) { entry ->
        val profileId = entry.arguments?.getString("profileId") ?: return@composable
        val metricId = entry.arguments?.getString("metricId") ?: return@composable
        managedGuard(profileId) {
            AutomationMetricFieldsPage(profileId = profileId, metricId = metricId, onBack = { navController.popBackStack() })
        }
    }
    composable(AutomationRoutes.SCHEDULE) { entry ->
        val profileId = entry.arguments?.getString("profileId") ?: return@composable
        managedGuard(profileId) {
            ProfileSchedulePage(
                profileId = profileId,
                onBack = { navController.popBackStack() },
                showsAccessNote = showsScheduleAccessNote,
            )
        }
    }
}

/** How long after the last change a page saves; leaving the page saves at once. */
private const val AUTOSAVE_DELAY_MILLIS = 400L

/** A page's edited value and the value last written. */
@Stable
internal class ProfileAutosave<T>(initial: T) {
    var value by mutableStateOf(initial)
    var saved by mutableStateOf(initial)
        internal set
    val isDirty: Boolean get() = value != saved

    /** Leaves an unsaved (invalid) change behind, as "Discard change" does. */
    fun discard() {
        value = saved
    }
}

/**
 * Saves [ProfileAutosave.value] shortly after it changes and at once when the page goes away.
 * A change made while settings are locked is undone and the lock's notice explains why; an
 * invalid value is never saved.
 */
@Composable
internal fun <T> rememberProfileAutosave(
    key: String,
    initial: T,
    isValid: (T) -> Boolean = { true },
    save: (T) -> Unit,
): ProfileAutosave<T> {
    val state = remember(key) { ProfileAutosave(initial) }
    val protection by rememberUpdatedState(LocalConfigurationProtection.current)
    val currentSave by rememberUpdatedState(save)
    val currentValid by rememberUpdatedState(isValid)
    LaunchedEffect(state) {
        snapshotFlow { state.value }.collectLatest { value ->
            if (value == state.saved) return@collectLatest
            if (protection.enabled) {
                protection.onBlockedChange()
                state.discard()
                return@collectLatest
            }
            if (!currentValid(value)) return@collectLatest
            delay(AUTOSAVE_DELAY_MILLIS)
            currentSave(value)
            state.saved = value
        }
    }
    DisposableEffect(state) {
        onDispose {
            val value = state.value
            if (value != state.saved && !protection.enabled && currentValid(value)) {
                currentSave(value)
                state.saved = value
            }
        }
    }
    return state
}

/**
 * Back for a page that can hold an invalid change: leaving with one asks before discarding it,
 * so Back never drops a change without saying so. Returns the Back action to use.
 */
@Composable
internal fun guardedBack(holdsInvalidChange: Boolean, reason: String, onDiscard: () -> Unit, onBack: () -> Unit): () -> Unit {
    var confirm by remember { mutableStateOf(false) }
    BackHandler(enabled = holdsInvalidChange) { confirm = true }
    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(stringResource(R.string.profile_page_discard_title)) },
            text = { Text(reason) },
            confirmButton = {
                TextButton(onClick = {
                    confirm = false
                    onDiscard()
                    onBack()
                }) { Text(stringResource(R.string.profile_page_discard), color = LocalGeistColors.current.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirm = false }) { Text(stringResource(R.string.profile_page_keep_editing)) }
            },
        )
    }
    return { if (holdsInvalidChange) confirm = true else onBack() }
}

/** One automation's settings page, seeded once from the stored profile. */
@Composable
fun AutomationProfilePage(
    profileId: String,
    page: AutomationPage,
    onBack: () -> Unit,
    onOpenPage: (AutomationPage) -> Unit,
    sleepDayAttribution: SleepDayAttribution,
    onSleepDayAttributionChanged: (SleepDayAttribution) -> Unit,
    /** Opens "<Metric> fields" for one metric (#546). */
    onOpenFields: (String) -> Unit = {},
    clinicEndpointUrl: String? = null,
    profilesViewModel: ExportProfilesViewModel = hiltViewModel(),
) {
    val uiState by profilesViewModel.uiState.collectAsStateWithLifecycle()
    val row = uiState.rows.firstOrNull { it.profile.id == profileId }
    if (row == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = LocalGeistColors.current.brandPrimary)
        }
        return
    }
    // Seeded once: later saves refresh the stored profile without resetting what is on screen.
    val stored = remember(profileId) { ExportProfilesViewModel.initialEditDraft(row.profile, uiState.currentSettings, isActive = row.isActive) }
    val key = "$profileId/${page.key}"
    val saveDraft: ((ExportProfileEditorDraft) -> ExportProfileEditorDraft) -> Unit = { change ->
        profilesViewModel.saveDraft(profileId, change)
    }
    when (page) {
        AutomationPage.METRICS -> {
            val state = rememberProfileAutosave(key, stored.settings.metricSelection) { value ->
                saveDraft { it.copy(settings = it.settings.withMetricSelection(value)) }
            }
            // Fields counts follow the stored profile, which the fields page saves to.
            val liveFields = remember(row.profile, uiState.currentSettings) {
                ExportProfilesViewModel.initialEditDraft(row.profile, uiState.currentSettings, isActive = row.isActive).settings.formatCustomization.frontmatterConfig
            }
            MetricSelectionScreen(
                metricSelection = state.value, onSelectionChanged = { state.value = it }, onBack = onBack,
                fieldsConfiguration = liveFields, onOpenFields = onOpenFields,
            )
        }
        AutomationPage.FORMAT -> {
            val state = rememberProfileAutosave(key, stored.settings.formatCustomization) { value ->
                // Frontmatter fields save on their own page; never undo them with this copy.
                saveDraft {
                    it.copy(
                        settings = it.settings.copy(
                            formatCustomization = value.copy(frontmatterConfig = it.settings.formatCustomization.frontmatterConfig),
                        ),
                    )
                }
            }
            FormatCustomizationScreen(
                customization = state.value,
                onCustomizationChanged = { state.value = it },
                onNavigateToFrontmatter = { onOpenPage(AutomationPage.FRONTMATTER) },
                onBack = onBack,
            )
        }
        AutomationPage.FRONTMATTER -> {
            val state = rememberProfileAutosave(key, stored.settings.formatCustomization.frontmatterConfig) { value ->
                saveDraft {
                    it.copy(settings = it.settings.copy(formatCustomization = it.settings.formatCustomization.copy(frontmatterConfig = value)))
                }
            }
            FrontmatterCustomizationScreen(
                configuration = state.value, onConfigurationChanged = { state.value = it }, onBack = onBack,
                exportedMetricIds = stored.settings.metricSelection.enabledMetrics,
            )
        }
        AutomationPage.DAILY_NOTES -> {
            val state = rememberProfileAutosave(
                key, stored.settings.dailyNoteInjection, isValid = AutomationOutputPathValidation::isValidDailyNotes,
            ) { value ->
                saveDraft { it.copy(settings = it.settings.copy(dailyNoteInjection = value)) }
            }
            val back = guardedBack(
                holdsInvalidChange = state.isDirty && !AutomationOutputPathValidation.isValidDailyNotes(state.value),
                reason = stringResource(R.string.automation_output_path_invalid),
                onDiscard = state::discard,
                onBack = onBack,
            )
            DailyNoteInjectionScreen(settings = state.value, onSettingsChanged = { state.value = it }, onBack = back)
        }
        AutomationPage.ENTRIES -> {
            val state = rememberProfileAutosave(key, stored.settings.individualTracking, isValid = {
                AutomationOutputPathValidation.isValid(listOf(it.entriesFolder), it.filenameTemplate)
            }) { value ->
                saveDraft { it.copy(settings = it.settings.copy(individualTracking = value)) }
            }
            val valid = AutomationOutputPathValidation.isValid(listOf(state.value.entriesFolder), state.value.filenameTemplate)
            val back = guardedBack(
                holdsInvalidChange = state.isDirty && !valid,
                reason = stringResource(R.string.automation_output_path_invalid),
                onDiscard = state::discard,
                onBack = onBack,
            )
            IndividualTrackingScreen(settings = state.value, onSettingsChanged = { state.value = it }, onBack = back)
        }
        AutomationPage.FORMATS -> ProfileFormatsPage(
            key = key,
            stored = stored.settings,
            onSave = saveDraft,
            onBack = onBack,
            sleepDayAttribution = sleepDayAttribution,
            onSleepDayAttributionChanged = onSleepDayAttributionChanged,
        )
        AutomationPage.OUTPUT -> ProfileOutputPage(
            key = key,
            stored = stored,
            onSave = saveDraft,
            overlap = { draft ->
                profilesViewModel.draftOverlapPreview(profileId, draft.target, draft.folderUri, draft.settings)
            },
            onBack = onBack,
            clinicEndpointUrl = clinicEndpointUrl,
        )
    }
}

/** The part of a profile's settings the Formats page edits. */
internal data class FormatsDraft(
    val formats: Set<ExportFormat>,
    val includeMetadata: Boolean,
    val groupByCategory: Boolean,
    val includeGranularData: Boolean,
    val detailOverrides: Map<String, String>,
    val dailyNotesOnly: Boolean,
    val archiveExportFiles: Boolean,
    val generateRangeSummary: Boolean,
    val summaryOnlyExport: Boolean,
    val includeDataDictionary: Boolean,
) {
    fun applyTo(settings: ExportSettings): ExportSettings = settings.copy(
        dailyNoteInjection = settings.dailyNoteInjection.copy(
            dailyNotesOnly = dailyNotesOnly,
            enabled = settings.dailyNoteInjection.enabled || dailyNotesOnly,
        ),
        exportFormats = formats,
        includeMetadata = includeMetadata,
        groupByCategory = groupByCategory,
        includeGranularData = includeGranularData,
        detailOverrides = detailOverrides,
        archiveExportFiles = archiveExportFiles,
        generateRangeSummary = generateRangeSummary,
        summaryOnlyExport = summaryOnlyExport,
        includeDataDictionary = includeDataDictionary,
    )

    companion object {
        fun of(settings: ExportSettings) = FormatsDraft(
            formats = settings.exportFormats,
            includeMetadata = settings.includeMetadata,
            groupByCategory = settings.groupByCategory,
            includeGranularData = settings.includeGranularData,
            detailOverrides = settings.detailOverrides,
            // Only while injection is on, whatever the export type: a saved flag left over from before
            // must not show the mode as on, nor turn injection back on in [applyTo].
            dailyNotesOnly = settings.dailyNoteInjection.run { enabled && dailyNotesOnly },
            archiveExportFiles = settings.archiveExportFiles,
            generateRangeSummary = settings.generateRangeSummary,
            summaryOnlyExport = settings.summaryOnlyExport,
            includeDataDictionary = settings.includeDataDictionary,
        )
    }
}

/**
 * Formats & detail (iOS `GlassFormatsScreen`).
 *
 * The page leads with the export type: Export now has no options of its own, so this is where an
 * automation chooses a raw Health Connect snapshot (JSON or NDJSON) over compatibility files.
 */
@Composable
internal fun ProfileFormatsPage(
    key: String,
    stored: ExportSettings,
    onSave: ((ExportProfileEditorDraft) -> ExportProfileEditorDraft) -> Unit,
    onBack: () -> Unit,
    sleepDayAttribution: SleepDayAttribution,
    onSleepDayAttributionChanged: (SleepDayAttribution) -> Unit,
) {
    val mode = rememberProfileAutosave("$key/mode", stored.exportMode) { value ->
        onSave { it.copy(settings = it.settings.copy(exportMode = value)) }
    }
    val typeChoice: @Composable () -> Unit = {
        ExportTypeChoice(selected = mode.value, onSelect = { mode.value = it })
    }
    // Both drafts live here so switching the type back and forth keeps each one's edits.
    val raw = rememberProfileAutosave("$key/raw", stored.rawSnapshot) { value ->
        onSave { it.copy(settings = it.settings.copy(rawSnapshot = value)) }
    }
    val formats = rememberProfileAutosave(
        key = key,
        initial = FormatsDraft.of(stored),
        isValid = { it.formats.isNotEmpty() || it.dailyNotesOnly },
    ) { value -> onSave { it.copy(settings = value.applyTo(it.settings)) } }
    val current = stored.copy(exportMode = mode.value)
    if (current.exportMode == ExportMode.RAW_SNAPSHOT) {
        RawSnapshotFormatsPage(current, raw, onBack, typeChoice)
    } else {
        CompatibilityFormatsPage(current, formats, onBack, sleepDayAttribution, onSleepDayAttributionChanged, typeChoice)
    }
}

@Composable
private fun RawSnapshotFormatsPage(
    stored: ExportSettings,
    raw: ProfileAutosave<RawSnapshotSettings>,
    onBack: () -> Unit,
    typeChoice: @Composable () -> Unit,
) {
    SubScreen(title = stringResource(R.string.formats_page_title), onBack = onBack) {
        PageColumn {
            typeChoice()
            RawSnapshotConfiguration(
                settings = stored.copy(rawSnapshot = raw.value),
                onFormatChanged = { raw.value = raw.value.copy(format = it) },
                onScopeChanged = { raw.value = raw.value.copy(scope = it) },
                onIncludeExerciseRoutesChanged = { raw.value = raw.value.copy(includeExerciseRoutes = it) },
            )
        }
    }
}

@Composable
private fun CompatibilityFormatsPage(
    stored: ExportSettings,
    state: ProfileAutosave<FormatsDraft>,
    onBack: () -> Unit,
    sleepDayAttribution: SleepDayAttribution,
    onSleepDayAttributionChanged: (SleepDayAttribution) -> Unit,
    typeChoice: @Composable () -> Unit,
) {
    val colors = LocalGeistColors.current
    val protection = LocalConfigurationProtection.current
    val draft = state.value
    // The detail section reads the page's own choices, over the stored settings.
    val settings = draft.applyTo(stored)
    val needsFormat = stringResource(R.string.formats_need_one)
    val back = guardedBack(
        holdsInvalidChange = state.isDirty && draft.formats.isEmpty() && !draft.dailyNotesOnly,
        reason = needsFormat,
        onDiscard = state::discard,
        onBack = onBack,
    )
    SubScreen(title = stringResource(R.string.formats_page_title), onBack = back) {
        PageColumn {
            typeChoice()
            SettingsToggleRow(
                shape = groupRowShape(0, 1),
                title = stringResource(R.string.formats_daily_notes_only),
                subtitle = stringResource(R.string.formats_daily_notes_only_sub),
                checked = draft.dailyNotesOnly,
                onCheckedChange = { state.value = draft.copy(dailyNotesOnly = it) },
            )
            SettingsGroupHeading(stringResource(R.string.formats_page_title))
            val formats = ExportFormat.entries
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                formats.forEachIndexed { index, format ->
                    SettingsToggleRow(
                        shape = groupRowShape(index, formats.size),
                        title = format.localizedDisplayName(),
                        subtitle = stringResource(
                            when (format) {
                                ExportFormat.MARKDOWN -> R.string.formats_markdown_description
                                ExportFormat.OBSIDIAN_BASES -> R.string.formats_bases_description
                                ExportFormat.JSON -> R.string.formats_json_description
                                ExportFormat.CSV -> R.string.formats_csv_description
                            },
                        ),
                        checked = format in draft.formats,
                        enabled = !draft.dailyNotesOnly,
                        onCheckedChange = { on ->
                            state.value = draft.copy(formats = if (on) draft.formats + format else draft.formats - format)
                        },
                    )
                }
            }
            if (ExportFormat.MARKDOWN in draft.formats) {
                Column(Modifier.padding(top = GeistSpacing.space4), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    SettingsToggleRow(
                        shape = groupRowShape(0, 2),
                        title = stringResource(R.string.formats_include_metadata),
                        subtitle = stringResource(R.string.formats_include_metadata_sub),
                        checked = draft.includeMetadata,
                        onCheckedChange = { state.value = draft.copy(includeMetadata = it) },
                    )
                    SettingsToggleRow(
                        shape = groupRowShape(1, 2),
                        title = stringResource(R.string.formats_group_by_category),
                        subtitle = stringResource(R.string.formats_group_by_category_sub),
                        checked = draft.groupByCategory,
                        onCheckedChange = { state.value = draft.copy(groupByCategory = it) },
                    )
                }
            }
            if (draft.formats.isEmpty() && !draft.dailyNotesOnly) {
                Text(
                    needsFormat,
                    style = GeistType.copy14,
                    color = colors.error,
                    modifier = Modifier.padding(start = GeistSpacing.space4, top = GeistSpacing.space3),
                )
            }

            SettingsGroupHeading(stringResource(R.string.formats_data_detail))
            SettingsToggleRow(
                shape = groupRowShape(0, 1),
                title = stringResource(R.string.granular_data_title),
                subtitle = stringResource(R.string.granular_data_description),
                checked = draft.includeGranularData,
                onCheckedChange = { state.value = draft.copy(includeGranularData = it) },
            )
            ExportDetailOverridesSection(
                settings = settings,
                onDetailChoiceChanged = { group, choice ->
                    state.value = draft.copy(detailOverrides = settings.withDetailChoice(group, choice).detailOverrides)
                },
            )
            Text(
                stringResource(R.string.formats_uploads_note),
                style = GeistType.copy14,
                color = colors.secondary,
                modifier = Modifier.padding(start = GeistSpacing.space4, top = GeistSpacing.space2),
            )

            // A device-local capture preference: it applies to every automation and saves at once.
            SettingsGroupHeading(stringResource(R.string.formats_sleep_day))
            SettingsFieldRow(shape = groupRowShape(0, 1)) {
                SettingsSegmentedChoice(
                    options = listOf(SleepDayAttribution.NIGHT_BEGINS, SleepDayAttribution.MORNING_ENDS),
                    selected = sleepDayAttribution,
                    label = { mode ->
                        stringResource(
                            when (mode) {
                                SleepDayAttribution.NIGHT_BEGINS -> R.string.sleep_attribution_night_begins
                                SleepDayAttribution.MORNING_ENDS -> R.string.sleep_attribution_morning_ends
                            },
                        )
                    },
                    onSelect = { mode ->
                        if (protection.enabled) protection.onBlockedChange() else onSleepDayAttributionChanged(mode)
                    },
                    enabled = { it.isAvailableForShippedProfiles },
                )
                Text(
                    stringResource(
                        when (sleepDayAttribution) {
                            SleepDayAttribution.NIGHT_BEGINS -> R.string.sleep_attribution_night_begins_description
                            SleepDayAttribution.MORNING_ENDS -> if (sleepDayAttribution.isAvailableForShippedProfiles) {
                                R.string.sleep_attribution_morning_ends_wake_description
                            } else {
                                R.string.sleep_attribution_morning_ends_description
                            }
                        },
                    ) + " " + stringResource(R.string.formats_sleep_day_note),
                    style = GeistType.copy14,
                    color = colors.secondary,
                )
            }

            val writesFolder = stored.exportTarget == ExportTarget.DEVICE_FOLDER
            SettingsGroupHeading(stringResource(R.string.formats_summaries))
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                val rows = if (draft.generateRangeSummary) 2 else 1
                SettingsToggleRow(
                    shape = groupRowShape(0, rows),
                    title = stringResource(R.string.formats_range_summaries),
                    subtitle = stringResource(
                        if (writesFolder) R.string.formats_range_summaries_sub else R.string.formats_range_summaries_folder_only,
                    ),
                    checked = draft.generateRangeSummary,
                    // An automation moved to another destination can still turn them off.
                    enabled = !draft.dailyNotesOnly && (writesFolder || draft.generateRangeSummary),
                    onCheckedChange = { state.value = draft.copy(generateRangeSummary = it) },
                )
                if (draft.generateRangeSummary) {
                    SettingsToggleRow(
                        shape = groupRowShape(1, rows),
                        title = stringResource(R.string.formats_range_summary_only),
                        subtitle = stringResource(R.string.formats_range_summary_only_sub),
                        checked = draft.summaryOnlyExport,
                        enabled = !draft.dailyNotesOnly && (writesFolder || draft.summaryOnlyExport),
                        onCheckedChange = { state.value = draft.copy(summaryOnlyExport = it) },
                    )
                }
            }

            SettingsGroupHeading(stringResource(R.string.formats_packaging))
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                SettingsToggleRow(
                    shape = groupRowShape(0, 2),
                    title = stringResource(R.string.formats_zip),
                    subtitle = stringResource(R.string.formats_zip_sub),
                    checked = draft.archiveExportFiles,
                    enabled = !draft.dailyNotesOnly,
                    onCheckedChange = { state.value = draft.copy(archiveExportFiles = it) },
                )
                SettingsToggleRow(
                    shape = groupRowShape(1, 2),
                    title = stringResource(R.string.formats_data_dictionary),
                    subtitle = stringResource(R.string.formats_data_dictionary_sub, ExportSettings.DATA_DICTIONARY_FILENAME),
                    checked = draft.includeDataDictionary,
                    enabled = !draft.dailyNotesOnly,
                    onCheckedChange = { state.value = draft.copy(includeDataDictionary = it) },
                )
            }
        }
    }
}

/** Everything the Output page saves, compared as one value for autosave. */
private data class OutputDraft(
    val target: ExportTarget,
    val folderUri: String?,
    val folderDisplayName: String?,
    val apiEndpointUrl: String,
    val agentDataGatewayUrl: String,
    val subfolder: String,
    val folderOrganization: FolderOrganization,
    val folderStructure: String,
    val organizeFormatsIntoFolders: Boolean,
    /** As typed; [applyTo] stores the sanitized prefix, so spaces can be typed between words. */
    val filenamePrefix: String,
    val filenameFormat: String,
    val writeMode: WriteMode,
) {
    val hasValidPaths: Boolean
        get() = AutomationOutputPathValidation.isValid(
            listOf(subfolder, folderStructure),
            ExportSettings.sanitizedFilenamePrefix(filenamePrefix) + filenameFormat,
        )

    val isValid: Boolean
        get() = hasValidPaths && when (target) {
            ExportTarget.GOOGLE_DRIVE -> true
            ExportTarget.DEVICE_FOLDER -> true
            ExportTarget.API_ENDPOINT -> APIExportEndpoint.isConfigured(apiEndpointUrl)
            ExportTarget.AGENT_DATA_GATEWAY -> AgentDataGatewayEndpoint.isConfigured(agentDataGatewayUrl)
        }

    /** Follows a saved endpoint from [oldUrl] to [newUrl] ("" once deleted); any other URL stays. */
    fun movingEndpoint(oldUrl: String, newUrl: String): OutputDraft =
        if (APIExportEndpoint.normalizedOrNull(apiEndpointUrl) == oldUrl) copy(apiEndpointUrl = newUrl) else this

    fun applyTo(draft: ExportProfileEditorDraft): ExportProfileEditorDraft = draft.copy(
        target = target,
        folderUri = folderUri,
        folderDisplayName = folderDisplayName,
        apiEndpointUrl = apiEndpointUrl,
        agentDataGatewayUrl = agentDataGatewayUrl,
        settings = draft.settings.copy(
            subfolder = subfolder,
            folderOrganization = folderOrganization,
            folderStructure = folderStructure,
            organizeFormatsIntoFolders = organizeFormatsIntoFolders,
            filenamePrefix = ExportSettings.sanitizedFilenamePrefix(filenamePrefix),
            filenameFormat = filenameFormat,
            writeMode = writeMode,
        ),
    )

    companion object {
        fun of(draft: ExportProfileEditorDraft) = OutputDraft(
            target = draft.target,
            folderUri = draft.folderUri,
            folderDisplayName = draft.folderDisplayName,
            apiEndpointUrl = draft.apiEndpointUrl,
            agentDataGatewayUrl = draft.agentDataGatewayUrl,
            subfolder = draft.settings.subfolder,
            folderOrganization = draft.settings.folderOrganization,
            folderStructure = draft.settings.folderStructure,
            organizeFormatsIntoFolders = draft.settings.organizeFormatsIntoFolders,
            filenamePrefix = draft.settings.filenamePrefix,
            filenameFormat = draft.settings.filenameFormat,
            writeMode = draft.settings.writeMode,
        )
    }
}

/** Test tags of the Output page (iOS `glass.output.*`). */
internal object AutomationOutputTags {
    const val RESET_CONFIGURATION = "automation.output.resetConfiguration"
    const val RESET_CONFIGURATION_CONFIRM = "automation.output.resetConfiguration.confirm"
}

/** Output (iOS `GlassOutputScreen`): where an automation writes, how files are named, and overwrites. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ProfileOutputPage(
    key: String,
    stored: ExportProfileEditorDraft,
    onSave: ((ExportProfileEditorDraft) -> ExportProfileEditorDraft) -> Unit,
    overlap: (ExportProfileEditorDraft) -> List<String>,
    onBack: () -> Unit,
    clinicEndpointUrl: String? = null,
    endpointsViewModel: APIEndpointsViewModel = hiltViewModel(),
) {
    val colors = LocalGeistColors.current
    val context = LocalContext.current
    val protection = LocalConfigurationProtection.current
    val state = rememberProfileAutosave(key, OutputDraft.of(stored), isValid = { it.isValid }) { value ->
        onSave { value.applyTo(it) }
    }
    var confirmReset by remember { mutableStateOf(false) }
    // The rest of the profile as this page last saw it, so the path preview follows a reset.
    var base by remember(key) { mutableStateOf(stored) }
    // 3.5 parity: return this automation's export settings to their defaults. The page's own
    // destination, folder and subfolder stay; an invalid unsaved edit is dropped, never saved.
    val resetConfiguration = {
        val current = if (state.value.isValid) state.value else state.saved
        base = current.applyTo(base).resettingExportConfiguration()
        val reset = OutputDraft.of(base)
        state.value = reset
        state.saved = reset
        onSave { reset.applyTo(it).resettingExportConfiguration() }
    }
    val draft = state.value
    val attemptChange: (() -> Unit) -> Unit = { change ->
        if (protection.enabled) protection.onBlockedChange() else change()
    }
    val endpointSheet by endpointsViewModel.sheet.collectAsStateWithLifecycle()
    endpointSheet?.let { sheet ->
        APIEndpointSheet(
            state = sheet,
            onUpdate = endpointsViewModel::update,
            onTest = endpointsViewModel::testConnection,
            onSave = {
                val previousUrl = endpointsViewModel.rows.value.firstOrNull { it.endpoint.id == sheet.editingId }?.endpoint?.url
                endpointsViewModel.save { endpoint ->
                    // Editing already moved every stored binding to the new URL, so the last saved
                    // value follows it: discarding or resetting must not bring the old URL back.
                    if (previousUrl != null) state.saved = state.saved.movingEndpoint(previousUrl, endpoint.url)
                    // A new or edited endpoint becomes this automation's selection.
                    state.value = state.value.copy(apiEndpointUrl = endpoint.url)
                }
            },
            onDismiss = endpointsViewModel::dismiss,
            onRequestDelete = endpointsViewModel::requestDelete,
            onDelete = {
                // Deleting already unbound the stored profile; clear both copies the same way.
                endpointsViewModel.delete { removed ->
                    state.saved = state.saved.movingEndpoint(removed.url, "")
                    state.value = state.value.movingEndpoint(removed.url, "")
                }
            },
        )
    }
    val folderPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        val files = FileExportManager(context)
        files.takePersistablePermission(uri)
        state.value = state.value.copy(folderUri = uri.toString(), folderDisplayName = files.getFolderDisplayName(uri.toString()))
    }
    val invalidReason = stringResource(
        when {
            !draft.hasValidPaths -> R.string.automation_output_path_invalid
            draft.target == ExportTarget.API_ENDPOINT -> R.string.endpoint_not_configured
            else -> R.string.output_endpoint_invalid
        },
    )
    val back = guardedBack(
        holdsInvalidChange = state.isDirty && !draft.isValid,
        reason = invalidReason,
        onDiscard = state::discard,
        onBack = onBack,
    )
    val preview = draft.applyTo(base)
    SubScreen(title = stringResource(R.string.output_page_title), onBack = back) {
        PageColumn(Modifier.imePadding()) {
            SettingsGroupHeading(stringResource(R.string.output_where))
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                SettingsFieldRow(shape = groupRowShape(0, 2)) {
                    Text(stringResource(R.string.output_destination), style = GeistType.label16, color = colors.primary)
                    SettingsSegmentedChoice(
                        options = ExportTarget.entries.toList(),
                        selected = draft.target,
                        label = { target ->
                            stringResource(
                                when (target) {
                                    ExportTarget.DEVICE_FOLDER -> R.string.m3_profiles_editor_target_device
                                    ExportTarget.GOOGLE_DRIVE -> R.string.google_drive_title
                                    ExportTarget.API_ENDPOINT -> R.string.m3_profiles_editor_target_api
                                    ExportTarget.AGENT_DATA_GATEWAY -> R.string.export_preview_gateway_destination
                                },
                            )
                        },
                        onSelect = { state.value = draft.copy(target = it) },
                    )
                }
                SettingsFieldRow(shape = groupRowShape(1, 2)) {
                    when (draft.target) {
                        ExportTarget.DEVICE_FOLDER -> {
                            Text(stringResource(R.string.output_folder), style = GeistType.label16, color = colors.primary)
                            Text(
                                draft.folderDisplayName ?: draft.folderUri ?: stringResource(R.string.output_folder_app),
                                style = GeistType.copy14Mono,
                                color = colors.secondary,
                            )
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space2),
                                verticalArrangement = Arrangement.spacedBy(GeistSpacing.space2),
                            ) {
                                SecondaryButton(
                                    text = stringResource(
                                        if (draft.folderUri == null) R.string.folder_destination_choose else R.string.folder_destination_change,
                                    ),
                                    onClick = { folderPicker.launch(null) },
                                )
                                if (draft.folderUri != null) {
                                    TextButton(onClick = { state.value = draft.copy(folderUri = null, folderDisplayName = null) }) {
                                        Text(stringResource(R.string.output_use_app_folder), style = GeistType.button14)
                                    }
                                }
                            }
                        }
                        ExportTarget.GOOGLE_DRIVE -> Text(stringResource(R.string.google_drive_title), style = GeistType.copy14, color = colors.secondary)
                        ExportTarget.API_ENDPOINT -> {
                            // Saved endpoints are shared: pick one, edit it in place, or add a new one.
                            val endpointRows by endpointsViewModel.rows.collectAsStateWithLifecycle()
                            SavedEndpointsPicker(
                                rows = endpointRows,
                                selectedUrl = draft.apiEndpointUrl,
                                onSelect = { attemptChange { state.value = draft.copy(apiEndpointUrl = it.url) } },
                                onEdit = { attemptChange { endpointsViewModel.openEdit(it.id) } },
                                onNew = { attemptChange(endpointsViewModel::openNew) },
                                readOnlyUrl = clinicEndpointUrl,
                            )
                            if (!APIExportEndpoint.isConfigured(draft.apiEndpointUrl)) {
                                Text(stringResource(R.string.endpoint_not_configured), style = GeistType.copy13, color = colors.error)
                            }
                        }
                        ExportTarget.AGENT_DATA_GATEWAY -> UrlField(
                            value = draft.agentDataGatewayUrl,
                            label = stringResource(R.string.agent_data_gateway_url_label),
                            error = stringResource(R.string.output_endpoint_invalid).takeIf { !AgentDataGatewayEndpoint.isConfigured(draft.agentDataGatewayUrl) },
                            onValueChange = { state.value = draft.copy(agentDataGatewayUrl = it) },
                        )
                    }
                }
            }

            SettingsGroupHeading(stringResource(R.string.output_files))
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                SettingsFieldRow(shape = groupRowShape(0, 5)) {
                    TemplateField(
                        value = draft.subfolder,
                        label = stringResource(R.string.health_subfolder_label),
                        onValueChange = { state.value = draft.copy(subfolder = it) },
                    )
                }
                SettingsFieldRow(shape = groupRowShape(1, 5)) {
                    Text(stringResource(R.string.folder_organization_label), style = GeistType.label16, color = colors.primary)
                    SettingsSegmentedChoice(
                        options = FolderOrganization.entries.toList(),
                        selected = draft.folderOrganization,
                        label = { organization ->
                            stringResource(
                                when (organization) {
                                    FolderOrganization.FLAT -> R.string.folder_organization_flat_label
                                    FolderOrganization.BY_YEAR -> R.string.folder_organization_by_year_label
                                    FolderOrganization.BY_MONTH -> R.string.folder_organization_by_month_label
                                    FolderOrganization.BY_YEAR_MONTH -> R.string.folder_organization_by_year_month_label
                                },
                            )
                        },
                        onSelect = { state.value = draft.copy(folderOrganization = it) },
                    )
                    SecondaryButton(
                        text = stringResource(R.string.folder_organization_by_year_week_label),
                        onClick = { state.value = draft.copy(folderStructure = ExportSettings.YEAR_WEEK_FOLDER_TEMPLATE) },
                    )
                    TemplateField(
                        value = draft.folderStructure,
                        label = stringResource(R.string.folder_structure_template_label),
                        onValueChange = { state.value = draft.copy(folderStructure = it) },
                    )
                }
                SettingsToggleRow(
                    shape = groupRowShape(2, 5),
                    title = stringResource(R.string.format_folders_title),
                    subtitle = stringResource(R.string.format_folders_description),
                    checked = draft.organizeFormatsIntoFolders,
                    onCheckedChange = { state.value = draft.copy(organizeFormatsIntoFolders = it) },
                )
                SettingsFieldRow(shape = groupRowShape(3, 5)) {
                    TemplateField(
                        value = draft.filenamePrefix,
                        label = stringResource(R.string.filename_prefix_label),
                        supporting = stringResource(R.string.filename_prefix_description),
                        supportingStyle = GeistType.copy13,
                        onValueChange = { state.value = draft.copy(filenamePrefix = it) },
                    )
                }
                SettingsFieldRow(shape = groupRowShape(4, 5)) {
                    TemplateField(
                        value = draft.filenameFormat,
                        label = stringResource(R.string.m3_profiles_editor_filename_template),
                        supporting = stringResource(R.string.filename_template_tokens),
                        onValueChange = { state.value = draft.copy(filenameFormat = it) },
                    )
                }
            }

            if (!draft.hasValidPaths) {
                Text(invalidReason, style = GeistType.copy14, color = colors.warning)
            }

            SettingsGroupHeading(stringResource(R.string.output_when_file_exists))
            SettingsFieldRow(shape = groupRowShape(0, 1)) {
                SettingsSegmentedChoice(
                    options = WriteMode.entries.toList(),
                    selected = draft.writeMode,
                    label = { it.localizedDisplayName() },
                    onSelect = { state.value = draft.copy(writeMode = it) },
                )
                Text(stringResource(R.string.output_write_mode_note), style = GeistType.copy14, color = colors.secondary)
            }

            val yesterday = LocalDate.now().minusDays(1)
            val plan = preview.settings.outputPlan
            val paths = if (plan.dailyNotesOnly) listOf(preview.settings.dailyNoteInjection.resolvedPath(yesterday))
            else if (plan.summaryOnly && !plan.archive) ExportFormat.entries.filter { it in plan.aggregateFormats }
                .map { preview.settings.rangeSummaryRelativePath(yesterday, yesterday, it) }
            else if (plan.archive) listOf(preview.settings.exportArchiveRelativePath(listOf(yesterday)))
            else ExportFormat.entries.filter { it in plan.aggregateFormats }
                .map { preview.settings.aggregateRelativePath(yesterday, it) }
            if (draft.target == ExportTarget.DEVICE_FOLDER && paths.isNotEmpty()) {
                SettingsGroupHeading(stringResource(R.string.output_writes_to))
                SettingsFieldRow(shape = groupRowShape(0, 1)) {
                    paths.forEach { Text(it, style = GeistType.copy13Mono, color = colors.primary) }
                }
            }

            val overlapping = overlap(preview)
            if (overlapping.isNotEmpty()) {
                Text(
                    stringResource(R.string.m3_profiles_editor_overlap, overlapping.joinToString(", ")),
                    style = GeistType.copy14,
                    color = colors.warning,
                    modifier = Modifier.padding(start = GeistSpacing.space4, end = GeistSpacing.space4, top = GeistSpacing.space4),
                )
            }

            Box(
                Modifier
                    .padding(top = GeistSpacing.space8)
                    .fillMaxWidth()
                    .heightIn(min = 56.dp)
                    .clip(RoundedCornerShape(GeistRadii.listGroup))
                    .background(colors.background200)
                    .clickable(role = Role.Button) {
                        if (protection.enabled) protection.onBlockedChange() else confirmReset = true
                    }
                    .testTag(AutomationOutputTags.RESET_CONFIGURATION),
                contentAlignment = Alignment.Center,
            ) {
                Text(stringResource(R.string.output_reset_configuration), style = GeistType.label16, color = colors.error)
            }
        }
    }

    if (confirmReset) {
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            title = { Text(stringResource(R.string.output_reset_configuration_title)) },
            text = { Text(stringResource(R.string.output_reset_configuration_message)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmReset = false
                        if (protection.enabled) protection.onBlockedChange() else resetConfiguration()
                    },
                    modifier = Modifier.testTag(AutomationOutputTags.RESET_CONFIGURATION_CONFIRM),
                ) { Text(stringResource(R.string.reset_to_defaults), color = colors.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmReset = false }) { Text(stringResource(R.string.cancel)) }
            },
        )
    }
}

@Composable
private fun PageColumn(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(start = GeistSpacing.space4, end = GeistSpacing.space4, bottom = GeistSpacing.space8),
        content = content,
    )
}

@Composable
private fun TemplateField(
    value: String,
    label: String,
    onValueChange: (String) -> Unit,
    supporting: String? = null,
    supportingStyle: TextStyle = GeistType.copy13Mono,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        supportingText = supporting?.let { { Text(it, style = supportingStyle) } },
        singleLine = true,
        textStyle = GeistType.copy14Mono,
        colors = settingsTextFieldColors(),
        shape = settingsTextFieldShape,
        modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
    )
}

@Composable
private fun UrlField(value: String, label: String, error: String?, onValueChange: (String) -> Unit) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        isError = error != null,
        supportingText = error?.let { { Text(it) } },
        singleLine = true,
        textStyle = GeistType.copy14Mono,
        colors = settingsTextFieldColors(),
        shape = settingsTextFieldShape,
        modifier = Modifier.fillMaxWidth(),
    )
}

/**
 * "<Metric> fields" for one automation (#546). The page holds only the switches changed here and
 * applies them onto the stored profile when it saves, so a metric turned on in Metrics a moment
 * earlier (which turns all of its fields on) is never undone by a stale copy.
 */
@Composable
fun AutomationMetricFieldsPage(
    profileId: String,
    metricId: String,
    onBack: () -> Unit,
    profilesViewModel: ExportProfilesViewModel = hiltViewModel(),
) {
    val uiState by profilesViewModel.uiState.collectAsStateWithLifecycle()
    val row = uiState.rows.firstOrNull { it.profile.id == profileId }
    if (row == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = LocalGeistColors.current.brandPrimary)
        }
        return
    }
    val state = rememberProfileAutosave("$profileId/fields/$metricId", emptyMap<String, Boolean>()) { switches ->
        profilesViewModel.saveDraft(profileId) { draft ->
            val settings = draft.settings
            val config = settings.formatCustomization.frontmatterConfig.withFieldSwitches(switches)
            draft.copy(settings = settings.copy(formatCustomization = settings.formatCustomization.copy(frontmatterConfig = config)))
        }
    }
    val stored = remember(row.profile, uiState.currentSettings) {
        ExportProfilesViewModel.initialEditDraft(row.profile, uiState.currentSettings, isActive = row.isActive).settings.formatCustomization.frontmatterConfig
    }
    val shown = stored.withFieldSwitches(state.value)
    MetricFieldsScreen(
        metricId = metricId,
        configuration = shown,
        onConfigurationChanged = { edited ->
            // Only the switches flipped here, so other fields always follow the stored profile.
            state.value = state.value + MetricFieldChoice.switches(edited, metricId).filter { (key, on) -> shown.isFieldEnabled(key) != on }
        },
        onBack = onBack,
    )
}
