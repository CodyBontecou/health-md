package com.healthmd.presentation.schedule

import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import android.text.format.DateFormat
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material.icons.outlined.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import com.healthmd.presentation.common.HealthDatePicker
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.domain.model.ExportTarget
import com.healthmd.presentation.common.LocalConfigurationProtection
import com.healthmd.presentation.common.SubScreen
import com.healthmd.presentation.export.ExportProfilesViewModel
import com.healthmd.presentation.settings.SettingsFieldRow
import com.healthmd.presentation.settings.SettingsGroupHeading
import com.healthmd.presentation.settings.SettingsSegmentedChoice
import com.healthmd.presentation.settings.SettingsToggleRow
import com.healthmd.presentation.settings.groupRowShape
import com.healthmd.presentation.theme.GeistRadii
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors
import com.healthmd.BuildConfig
import com.healthmd.presentation.schedule.composer.SyntheticAutomationSurface
import com.healthmd.testing.TestMode
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle

/** The Android scheduling guide's section on background timing and readiness. */
private const val BACKGROUND_TIMING_URL = "https://healthmd.app/docs/android/#background-readiness-and-scheduled-cancellation"

/**
 * An automation's schedule (iOS `GlassScheduleSheet`): a pushed page that saves as it
 * changes, with the same fields and save path as the profile schedule editor, plus the
 * pending-recovery discard. "Include today" is not offered: Android has it planned.
 */
@Composable
fun ProfileSchedulePage(
    profileId: String,
    onBack: () -> Unit,
    showsAccessNote: Boolean,
    profilesViewModel: ExportProfilesViewModel = hiltViewModel(),
    schedulesViewModel: ProfileSchedulesViewModel = hiltViewModel(),
) {
    val uiState by profilesViewModel.uiState.collectAsStateWithLifecycle()
    val schedules by schedulesViewModel.uiState.collectAsStateWithLifecycle()
    val row = uiState.rows.firstOrNull { it.profile.id == profileId }
    if (row == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = LocalGeistColors.current.brandPrimary)
        }
        return
    }
    val initial = remember(profileId) {
        row.entry ?: ProfileScheduleForm.newEntry(
            profileId = profileId,
            hour = uiState.currentSettings.scheduleHour,
            minute = uiState.currentSettings.scheduleMinute,
            today = LocalDate.now(),
            zone = ZoneId.systemDefault(),
        )
    }
    val state = rememberProfileAutosave("$profileId/schedule", initial) { profilesViewModel.saveEntry(it) }
    val draft = state.value
    // Repeat is the user's choice while the page is open, even when a custom count reads as one day.
    var frequency by rememberSaveable(profileId) { mutableStateOf(ProfileScheduleFrequency.of(initial)) }
    val protection = LocalConfigurationProtection.current
    val guarded: (() -> Unit) -> Unit = { action -> if (protection.enabled) protection.onBlockedChange() else action() }
    var confirmDiscard by remember { mutableStateOf(false) }
    val lockDescription = if (BuildConfig.AUTOMATION_SENTENCE_SURFACE && TestMode.isActive && protection.enabled) {
        stringResource(R.string.configuration_protection_blocked_title)
    } else null
    fun applyRepeat(choice: ProfileScheduleFrequency) {
        guarded {
            val current = state.value
            val selectedBefore = frequency
            val today = LocalDate.now()
            val next = ProfileScheduleForm.withFrequency(current, choice, today)
            frequency = choice
            state.value = next
            if (schedulesViewModel.rangeComparisonEnabled) {
                schedulesViewModel.observeScheduleEdit(
                    current, next, selectedBefore, choice, "repeat", choice.name.lowercase(), today.toEpochDay(),
                )
            }
        }
    }
    fun pickWeekday(weekday: Int) {
        val selected = frequency
        if (selected != ProfileScheduleFrequency.WEEKLY || weekday !in 1..7) return
        val current = state.value
        val next = current.copy(weekdayIso = weekday)
        state.value = next
        if (schedulesViewModel.rangeComparisonEnabled) {
            schedulesViewModel.observeWeekdayEdit(current, next, selected, weekday)
        }
    }

    SubScreen(title = stringResource(R.string.automation_detail_schedule), onBack = onBack) {
        Column(
            Modifier
                .fillMaxSize()
                .testTag("profile-schedule-controls")
                .semantics { if (lockDescription != null) stateDescription = lockDescription }
                .verticalScroll(rememberScrollState())
                .padding(start = GeistSpacing.space4, end = GeistSpacing.space4, bottom = GeistSpacing.space10),
        ) {
            ScheduleRows(
                draft = draft,
                frequency = frequency,
                onFrequency = ::applyRepeat,
                onChange = { state.value = it },
                onPickWeekday = ::pickWeekday,
                onMountedPicker = { action ->
                    val current = state.value
                    when {
                        frequency == ProfileScheduleFrequency.CUSTOM &&
                            projectedScheduleStartPicker(action, current.anchorEpochDay) -> WhenPicker.START
                        projectedScheduleTimePicker(action, current.hour, current.minute) -> WhenPicker.TIME
                        else -> null
                    }
                },
                onPickStart = { day ->
                    if (frequency == ProfileScheduleFrequency.CUSTOM) {
                        val current = state.value
                        val next = current.copy(anchorEpochDay = day)
                        state.value = next
                        if (schedulesViewModel.rangeComparisonEnabled) {
                            schedulesViewModel.observeScheduleEdit(current, next, frequency, frequency, "start", day)
                        }
                    }
                },
                onPickTime = { hour, minute ->
                    val current = state.value
                    val next = current.copy(hour = hour, minute = minute)
                    state.value = next
                    if (schedulesViewModel.rangeComparisonEnabled) {
                        schedulesViewModel.observeClockEdit(current, next, hour, minute)
                    }
                },
                onMountedCadenceChoice = { action ->
                    val current = state.value
                    val selected = frequency
                    fun applyEdit(next: ScheduledProfileEntry, kind: String, value: Any) {
                        state.value = next
                        if (schedulesViewModel.rangeComparisonEnabled) {
                            schedulesViewModel.observeScheduleEdit(current, next, selected, selected, kind, value)
                        }
                    }
                    when (action.firstOrNull()) {
                        'q' -> projectedScheduleRepeat(action, selected, ProfileScheduleFrequency.of(current))?.let(::applyRepeat)
                        'w' -> if (selected == ProfileScheduleFrequency.WEEKLY) {
                            projectedScheduleWeekday(action, current.weekdayIso)?.let(::pickWeekday)
                        } else Unit
                        'u' -> if (selected == ProfileScheduleFrequency.CUSTOM) {
                            projectedScheduleUnit(action, current.cadenceUnit)?.let { unit ->
                                applyEdit(current.copy(cadenceUnit = unit), "unit", unit.name.lowercase())
                            }
                        } else Unit
                        'i' -> if (selected == ProfileScheduleFrequency.CUSTOM) {
                            val bounds = 1..ProfileScheduleForm.MAX_CUSTOM_INTERVAL
                            projectedScheduleStep(action, current.cadenceValue, bounds)?.let { value ->
                                applyEdit(ProfileScheduleForm.withInterval(current, value), "interval", value - current.cadenceValue)
                            }
                        } else Unit
                        'b' -> {
                            val bounds = ProfileScheduleForm.MIN_LOOKBACK_DAYS..ProfileScheduleForm.MAX_LOOKBACK_DAYS
                            projectedScheduleStep(action, current.lookbackDays, bounds)?.let { value ->
                                applyEdit(ProfileScheduleForm.withLookback(current, value), "lookback", value - current.lookbackDays)
                            }
                        }
                        else -> Unit
                    }
                },
                onMountedPolicyChoice = { action ->
                    val current = state.value
                    fun applyToday(next: ScheduledProfileEntry, kind: String, value: Any) {
                        guarded {
                            state.value = next
                            if (schedulesViewModel.rangeComparisonEnabled) {
                                schedulesViewModel.observeTodayEdit(current, next, kind, value)
                            }
                        }
                    }
                    when (action.firstOrNull()) {
                        's' -> projectedScheduleToggle(action, 's', current.isEnabled)?.let { enabled ->
                            guarded { state.value = current.copy(isEnabled = enabled) }
                        }
                        'f' -> projectedScheduleToggle(action, 'f', current.todayRefreshEnabled)?.let { enabled ->
                            applyToday(current.copy(todayRefreshEnabled = enabled), "refresh-enabled", enabled)
                        }
                        'r' -> projectedScheduleRefreshInterval(action, current.todayRefreshMinutes, current.todayRefreshEnabled)?.let { minutes ->
                            applyToday(current.withTodayRefreshMinutes(minutes), "refresh-interval", minutes)
                        }
                        else -> Unit
                    }
                },
                onScheduleEdit = if (schedulesViewModel.rangeComparisonEnabled) {
                    { next, kind, value -> schedulesViewModel.observeScheduleEdit(draft, next, frequency, frequency, kind, value) }
                } else null,
                onTodayEdit = if (schedulesViewModel.rangeComparisonEnabled) {
                    { next, kind, value -> schedulesViewModel.observeTodayEdit(draft, next, kind, value) }
                } else null,
            )

            // Today Refresh resends the current day's complete snapshot, so receivers must upsert.
            if (row.profile.target == ExportTarget.API_ENDPOINT) {
                Footnote(stringResource(R.string.schedule_api_refresh_note))
                ReceiverCoverageSettingsButton(scope = profileId, uploadUrl = row.profile.apiEndpointUrl ?: uiState.currentSettings.apiEndpointUrl)
            }

            val liveEntry = row.entry
            if (liveEntry?.pendingExports?.isNotEmpty() == true) {
                PendingRecoveryCard(
                    range = pendingRecoveryRange(liveEntry),
                    discarding = schedules.discardingRecoveryProfileId != null,
                    failed = schedules.recoveryDiscardFailed,
                    onDiscard = { guarded { confirmDiscard = true } },
                )
            }

            val uriHandler = LocalUriHandler.current
            BackgroundTimingRow(onClick = { uriHandler.openUri(BACKGROUND_TIMING_URL) })
            if (showsAccessNote) Footnote(stringResource(R.string.schedule_access_note))
        }
    }

    if (confirmDiscard) {
        ProfileScheduleDiscardRecoveryDialog(
            profileName = row.profile.name,
            onDismiss = { confirmDiscard = false },
            onDiscard = {
                confirmDiscard = false
                guarded { schedulesViewModel.discardPendingRecovery(profileId) }
            },
        )
    }
}

private enum class WhenPicker { START, TIME }

@Composable
private fun ScheduleRows(
    draft: ScheduledProfileEntry,
    frequency: ProfileScheduleFrequency,
    onFrequency: (ProfileScheduleFrequency) -> Unit,
    onChange: (ScheduledProfileEntry) -> Unit,
    onPickWeekday: (Int) -> Unit,
    onMountedPicker: (String) -> WhenPicker?,
    onPickStart: (Long) -> Unit,
    onPickTime: (Int, Int) -> Unit,
    onMountedCadenceChoice: (String) -> Unit,
    onMountedPolicyChoice: (String) -> Unit,
    onScheduleEdit: ((ScheduledProfileEntry, String, Any) -> Unit)?,
    onTodayEdit: ((ScheduledProfileEntry, String, Any) -> Unit)?,
) {
    fun interval(value: Int) {
        val next = ProfileScheduleForm.withInterval(draft, value)
        onChange(next)
        onScheduleEdit?.invoke(next, "interval", value - draft.cadenceValue)
    }
    fun lookback(value: Int) {
        val next = ProfileScheduleForm.withLookback(draft, value)
        onChange(next)
        onScheduleEdit?.invoke(next, "lookback", value - draft.lookbackDays)
    }
    fun unit(value: ScheduledProfileCadenceUnit) {
        val next = draft.copy(cadenceUnit = value)
        onChange(next)
        onScheduleEdit?.invoke(next, "unit", value.name.lowercase())
    }
    fun refreshEnabled(value: Boolean) {
        val next = draft.copy(todayRefreshEnabled = value)
        onChange(next)
        onTodayEdit?.invoke(next, "refresh-enabled", value)
    }
    fun refreshInterval(value: Int) {
        val next = draft.withTodayRefreshMinutes(value)
        onChange(next)
        onTodayEdit?.invoke(next, "refresh-interval", value)
    }

    var picker by remember { mutableStateOf<WhenPicker?>(null) }
    val mountedFrame = if (BuildConfig.AUTOMATION_SENTENCE_SURFACE && TestMode.isActive) scheduleControlsFrame(draft, frequency) else null
    SyntheticAutomationSurface(mountedFrame, onChoice = { action ->
        when (action.firstOrNull()) {
            'a', 'p' -> onMountedPicker(action)?.let { picker = it }
            'q', 'w', 'u', 'i', 'b' -> onMountedCadenceChoice(action)
            's', 'f', 'r' -> onMountedPolicyChoice(action)
            else -> Unit
        }
    }) { mounted ->
        if (!mounted) {
            SettingsToggleRow(
                shape = groupRowShape(0, 1),
                title = stringResource(R.string.schedule_run_on_schedule),
                subtitle = stringResource(R.string.schedule_run_on_schedule_sub),
                checked = draft.isEnabled,
                onCheckedChange = { onChange(draft.copy(isEnabled = it)) },
                modifier = Modifier.padding(top = GeistSpacing.space2),
            )
            Heading(stringResource(R.string.schedule_when))
            NativeWhenRows(draft, frequency, onFrequency, onPickWeekday, ::interval, ::lookback, ::unit) { picker = it }
            Heading(stringResource(R.string.schedule_today))
            TodayRows(draft, ::refreshEnabled, ::refreshInterval)
        }
    }
    when (picker) {
        WhenPicker.START -> StartDateDialog(
            epochDay = draft.anchorEpochDay,
            onDismiss = { picker = null },
            onPick = { day ->
                picker = null
                onPickStart(day)
            },
        )
        WhenPicker.TIME -> PreferredTimeDialog(
            hour = draft.hour,
            minute = draft.minute,
            onDismiss = { picker = null },
            onPick = { hour, minute ->
                picker = null
                onPickTime(hour, minute)
            },
        )
        null -> Unit
    }
}

internal fun projectedScheduleStartPicker(command: String, anchorDay: Long): Boolean =
    anchorDay in LocalDate.MIN.toEpochDay()..LocalDate.MAX.toEpochDay() && command == "a$anchorDay"

internal fun projectedScheduleTimePicker(command: String, hour: Int, minute: Int): Boolean {
    if (hour !in 0..23 || minute !in 0..59) return false
    return command == "p" + hour.toString().padStart(2, '0') + minute.toString().padStart(2, '0')
}

internal fun projectedScheduleRepeat(
    command: String, selection: ProfileScheduleFrequency, persisted: ProfileScheduleFrequency,
): ProfileScheduleFrequency? {
    if (command.length != 4 || command[0] != 'q' || command[1] != selection.name.first().lowercaseChar() ||
        command[2] != persisted.name.first().lowercaseChar()) return null
    return when (command[3]) {
        'd' -> ProfileScheduleFrequency.DAILY
        'w' -> ProfileScheduleFrequency.WEEKLY
        'c' -> ProfileScheduleFrequency.CUSTOM.takeIf { persisted == it }
        't' -> ProfileScheduleFrequency.CUSTOM.takeIf { persisted != it }
        else -> null
    }
}

internal fun projectedScheduleStep(command: String, current: Int, range: IntRange): Int? {
    if (command.length !in 3..5 || (command[0] != 'i' && command[0] != 'b')) return null
    val delta = when (command[1]) {
        '+' -> 1
        '-' -> -1
        else -> return null
    }
    val text = command.substring(2)
    val target = text.toIntOrNull() ?: return null
    if (target.toString() != text || target !in range || target.toLong() - current != delta.toLong()) return null
    return target
}

internal fun projectedScheduleWeekday(command: String, current: Int): Int? {
    if (command.length != 3 || command[0] != 'w' || command[1] !in '1'..'7' || command[2] !in '1'..'7') {
        return null
    }
    return (command[2] - '0').takeIf { command[1] - '0' == current }
}

internal fun projectedScheduleUnit(command: String, current: ScheduledProfileCadenceUnit): ScheduledProfileCadenceUnit? {
    if (command.length != 4 || !command.startsWith("u-") || command[2] != current.name.first().lowercaseChar()) {
        return null
    }
    return when (command[3]) {
        'd' -> ScheduledProfileCadenceUnit.DAY
        'w' -> ScheduledProfileCadenceUnit.WEEK
        'm' -> ScheduledProfileCadenceUnit.MONTH
        else -> null
    }
}

internal fun projectedScheduleToggle(command: String, prefix: Char, current: Boolean): Boolean? {
    val before = if (current) '1' else '0'
    if (command.length != 3 || command[0] != prefix || command[1] != before) return null
    return when (command[2]) {
        '0' -> false
        '1' -> true
        else -> null
    }
}

internal fun projectedScheduleRefreshInterval(command: String, current: Int, enabled: Boolean): Int? {
    if (!enabled || command.length != 7 || command[0] != 'r' || command.drop(1).any { it !in '0'..'9' }) return null
    val before = command.substring(1, 4).toInt()
    val target = command.substring(4, 7).toInt()
    val options = ScheduledProfileEntry.TODAY_REFRESH_MINUTE_OPTIONS
    return target.takeIf { before == current && before in options && target in options }
}

@Composable
private fun scheduleControlsFrame(draft: ScheduledProfileEntry, frequency: ProfileScheduleFrequency): String? {
    val palette = LocalGeistColors.current
    fun rgba(color: Color): String {
        val argb = color.toArgb().toUInt()
        return "#" + ((argb shl 8) or (argb shr 24)).toString(16).padStart(8, '0')
    }
    val direction = if (LocalLayoutDirection.current == LayoutDirection.Rtl) "rtl" else "ltr"
    val intervalTitle = stringResource(R.string.schedule_every)
    val lookbackTitle = stringResource(R.string.schedule_look_back)
    val interval = JSONArray(listOf(
        intervalTitle, countText(draft.cadenceValue, draft.cadenceUnit),
        stringResource(R.string.schedule_decrease, intervalTitle), stringResource(R.string.schedule_increase, intervalTitle),
    ))
    val lookback = JSONArray(listOf(
        lookbackTitle, countText(draft.lookbackDays, ScheduledProfileCadenceUnit.DAY),
        stringResource(R.string.schedule_decrease, lookbackTitle), stringResource(R.string.schedule_increase, lookbackTitle),
    ))
    val locale = LocalConfiguration.current.locales[0]
    val weekday = JSONArray(listOf(
        stringResource(R.string.schedule_day),
        JSONArray((1..7).map { day ->
            JSONArray(listOf("day$day", java.time.DayOfWeek.of(day).getDisplayName(TextStyle.FULL, locale)))
        }),
    ))
    val unit = JSONArray(listOf(
        stringResource(R.string.schedule_unit),
        JSONArray(ScheduledProfileCadenceUnit.entries.map { unit ->
            JSONArray(listOf("u-${unit.name.lowercase()}", unitLabel(unit)))
        }),
    ))
    val start = if (frequency == ProfileScheduleFrequency.CUSTOM) JSONArray(listOf(
        stringResource(R.string.schedule_starting), startDateText(draft.anchorEpochDay, locale), draft.anchorEpochDay,
    )) else JSONObject.NULL
    val time = JSONArray(listOf(
        stringResource(R.string.schedule_preferred_time), clockText(draft.hour, draft.minute), draft.hour, draft.minute,
    ))
    val refresh = JSONArray(listOf(
        stringResource(R.string.schedule_every),
        JSONArray(ScheduledProfileEntry.TODAY_REFRESH_MINUTE_OPTIONS.map { minutes ->
            JSONArray(listOf("r$minutes", refreshIntervalLabel(minutes)))
        }),
    ))
    val policy = JSONArray(listOf(
        stringResource(R.string.schedule_when),
        stringResource(R.string.schedule_today),
        JSONArray(listOf(stringResource(R.string.schedule_run_on_schedule),
            stringResource(R.string.schedule_run_on_schedule_sub), draft.isEnabled)),
        JSONArray(listOf(stringResource(R.string.schedule_refresh_today), stringResource(R.string.schedule_refresh_today_sub))),
        JSONObject.NULL, refresh, draft.todayPolicyFrame(),
    ))
    val cadence = JSONArray(listOf("android", frequency.name.lowercase(), draft.cadenceValue, draft.cadenceUnit.name.lowercase(),
        draft.weekdayIso, draft.lookbackDays))
    return JSONArray(listOf(
        "schedule", direction, cadence, stringResource(R.string.schedule_repeat),
        JSONArray(listOf(stringResource(R.string.schedule_daily), stringResource(R.string.schedule_weekly), stringResource(R.string.schedule_custom))),
        interval, lookback, stringResource(R.string.schedule_look_back_sub),
        JSONArray(listOf(palette.primary, palette.gray.c700, palette.secondaryContainer, palette.onSecondaryContainer).map(::rgba)),
        JSONArray(listOf(weekday, unit, start, time)), policy,
    )).toString().takeIf { it.encodeToByteArray().size <= 16_384 }
}

@Composable
private fun NativeWhenRows(
    draft: ScheduledProfileEntry,
    frequency: ProfileScheduleFrequency,
    onFrequency: (ProfileScheduleFrequency) -> Unit,
    onPickWeekday: (Int) -> Unit,
    onInterval: (Int) -> Unit,
    onLookback: (Int) -> Unit,
    onUnit: (ScheduledProfileCadenceUnit) -> Unit,
    openPicker: (WhenPicker) -> Unit,
) {
    val colors = LocalGeistColors.current
    val locale = LocalConfiguration.current.locales[0]
    val rows = buildList<@Composable (androidx.compose.ui.graphics.Shape) -> Unit> {
        add { shape ->
            SettingsFieldRow(shape = shape) {
                Text(stringResource(R.string.schedule_repeat), style = GeistType.label16, color = colors.primary)
                SettingsSegmentedChoice(
                    options = ProfileScheduleFrequency.entries.toList(),
                    selected = frequency,
                    label = {
                        stringResource(
                            when (it) {
                                ProfileScheduleFrequency.DAILY -> R.string.schedule_daily
                                ProfileScheduleFrequency.WEEKLY -> R.string.schedule_weekly
                                ProfileScheduleFrequency.CUSTOM -> R.string.schedule_custom
                            },
                        )
                    },
                    onSelect = onFrequency,
                )
            }
        }
        if (frequency == ProfileScheduleFrequency.WEEKLY) {
            add { shape ->
                ValueRow(shape, stringResource(R.string.schedule_day)) {
                    MenuValue(
                        title = stringResource(R.string.schedule_day),
                        value = java.time.DayOfWeek.of(draft.weekdayIso).getDisplayName(TextStyle.FULL, locale),
                        options = (1..7).map { it to java.time.DayOfWeek.of(it).getDisplayName(TextStyle.FULL, locale) },
                        onSelect = onPickWeekday,
                    )
                }
            }
        }
        if (frequency == ProfileScheduleFrequency.CUSTOM) {
            add { shape ->
                ValueRow(shape, stringResource(R.string.schedule_every)) {
                    CountStepper(
                        title = stringResource(R.string.schedule_every),
                        value = draft.cadenceValue,
                        range = 1..ProfileScheduleForm.MAX_CUSTOM_INTERVAL,
                        valueText = countText(draft.cadenceValue, draft.cadenceUnit),
                        onValue = onInterval,
                        units = ScheduledProfileCadenceUnit.entries.map { it to unitLabel(it) },
                        onUnit = onUnit,
                    )
                }
            }
            add { shape ->
                ValueRow(shape, stringResource(R.string.schedule_starting), onClick = { openPicker(WhenPicker.START) }) {
                    Text(startDateText(draft.anchorEpochDay, locale), style = GeistType.label14, color = colors.secondary)
                }
            }
        }
        add { shape ->
            ValueRow(shape, stringResource(R.string.schedule_preferred_time), onClick = { openPicker(WhenPicker.TIME) }) {
                Text(clockText(draft.hour, draft.minute), style = GeistType.label14, color = colors.secondary)
            }
        }
        add { shape ->
            ValueRow(shape, stringResource(R.string.schedule_look_back), subtitle = stringResource(R.string.schedule_look_back_sub)) {
                CountStepper(
                    title = stringResource(R.string.schedule_look_back),
                    value = draft.lookbackDays,
                    range = ProfileScheduleForm.MIN_LOOKBACK_DAYS..ProfileScheduleForm.MAX_LOOKBACK_DAYS,
                    valueText = countText(draft.lookbackDays, ScheduledProfileCadenceUnit.DAY),
                    onValue = onLookback,
                )
            }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        rows.forEachIndexed { index, content -> content(groupRowShape(index, rows.size)) }
    }
}

private fun startDateText(day: Long, locale: java.util.Locale): String =
    LocalDate.ofEpochDay(day).format(DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "yMMMd"), locale))

@Composable
private fun TodayRows(draft: ScheduledProfileEntry, onRefreshEnabled: (Boolean) -> Unit, onRefreshInterval: (Int) -> Unit) {
    val count = if (draft.todayRefreshEnabled) 2 else 1
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        SettingsToggleRow(
            shape = groupRowShape(0, count),
            title = stringResource(R.string.schedule_refresh_today),
            subtitle = stringResource(R.string.schedule_refresh_today_sub),
            checked = draft.todayRefreshEnabled,
            onCheckedChange = onRefreshEnabled,
        )
        if (draft.todayRefreshEnabled) {
            SettingsFieldRow(shape = groupRowShape(1, count)) {
                Text(stringResource(R.string.schedule_every), style = GeistType.label16, color = LocalGeistColors.current.primary)
                SettingsSegmentedChoice(
                    options = ScheduledProfileEntry.TODAY_REFRESH_MINUTE_OPTIONS,
                    selected = draft.todayRefreshMinutes,
                    label = { refreshIntervalLabel(it) },
                    onSelect = onRefreshInterval,
                )
            }
        }
    }
}

@Composable
private fun refreshIntervalLabel(minutes: Int): String = if (minutes < 60) {
    stringResource(R.string.schedule_refresh_every_minutes, minutes)
} else {
    stringResource(R.string.schedule_refresh_every_hours, minutes / 60)
}

@Composable
private fun PendingRecoveryCard(range: String?, discarding: Boolean, failed: Boolean, onDiscard: () -> Unit) {
    val colors = LocalGeistColors.current
    Row(
        Modifier
            .padding(top = GeistSpacing.space6)
            .fillMaxWidth()
            .border(1.dp, colors.coverageMissing, RoundedCornerShape(GeistRadii.listGroup))
            .padding(GeistSpacing.space4),
        horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space3),
    ) {
        Icon(Icons.Outlined.Warning, contentDescription = null, tint = colors.coverageMissing)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GeistSpacing.space2)) {
            Text(stringResource(R.string.schedule_pending_recovery), style = GeistType.heading16, color = colors.primary)
            Text(
                if (range != null) stringResource(R.string.schedule_pending_recovery_range, range)
                else stringResource(R.string.schedule_pending_recovery_body),
                style = GeistType.copy14,
                color = colors.secondary,
            )
            OutlinedButton(onClick = onDiscard, enabled = !discarding, shape = CircleShape) {
                Text(stringResource(R.string.profile_schedule_discard_recovery), style = GeistType.button14)
            }
            if (failed) {
                Text(stringResource(R.string.profile_schedule_discard_recovery_failed), style = GeistType.copy14, color = colors.error)
            }
        }
    }
}

@Composable
private fun BackgroundTimingRow(onClick: () -> Unit) {
    val colors = LocalGeistColors.current
    Row(
        Modifier
            .padding(top = GeistSpacing.space6)
            .fillMaxWidth()
            .heightIn(min = 72.dp)
            .clip(RoundedCornerShape(GeistRadii.listGroup))
            .background(colors.background200)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = GeistSpacing.space4, vertical = GeistSpacing.space3),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space4),
    ) {
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.schedule_background_timing), style = GeistType.label16, color = colors.primary)
            Text(stringResource(R.string.schedule_background_timing_sub), style = GeistType.copy14, color = colors.secondary)
        }
        Icon(Icons.AutoMirrored.Outlined.OpenInNew, contentDescription = null, tint = colors.secondary)
    }
}

@Composable
private fun Heading(text: String) {
    SettingsGroupHeading(text)
}

@Composable
private fun Footnote(text: String) {
    Text(
        text,
        style = GeistType.copy14,
        color = LocalGeistColors.current.secondary,
        modifier = Modifier.padding(start = GeistSpacing.space4, end = GeistSpacing.space4, top = GeistSpacing.space2),
    )
}

/** A list-group row with a title (and subtitle) and a trailing control or value. */
@Composable
private fun ValueRow(
    shape: androidx.compose.ui.graphics.Shape,
    title: String,
    subtitle: String? = null,
    onClick: (() -> Unit)? = null,
    trailing: @Composable () -> Unit,
) {
    val colors = LocalGeistColors.current
    Row(
        Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.background200)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .heightIn(min = if (subtitle != null) 72.dp else 56.dp)
            .padding(horizontal = GeistSpacing.space4, vertical = GeistSpacing.space2),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space3),
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = GeistType.label16, color = colors.primary)
            subtitle?.let { Text(it, style = GeistType.copy14, color = colors.secondary) }
        }
        trailing()
        if (onClick != null) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = colors.secondary)
        }
    }
}

@Composable
private fun <T> MenuValue(title: String, value: String, options: List<Pair<T, String>>, onSelect: (T) -> Unit) {
    val colors = LocalGeistColors.current
    var open by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { open = true }, modifier = Modifier.semantics { contentDescription = "$title, $value" }) {
            Text(value, style = GeistType.label14, color = colors.secondary)
            Icon(Icons.Outlined.ArrowDropDown, contentDescription = null, tint = colors.secondary)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { (option, label) ->
                DropdownMenuItem(text = { Text(label) }, onClick = {
                    open = false
                    onSelect(option)
                })
            }
        }
    }
}

/**
 * "− 3 days +" (iOS `GlassCountStepper`). With [units], the value in the middle also opens a
 * menu of units, so the unit stays inline.
 */
@Composable
private fun CountStepper(
    title: String,
    value: Int,
    range: IntRange,
    valueText: String,
    onValue: (Int) -> Unit,
    units: List<Pair<ScheduledProfileCadenceUnit, String>> = emptyList(),
    onUnit: (ScheduledProfileCadenceUnit) -> Unit = {},
) {
    val colors = LocalGeistColors.current
    var open by remember { mutableStateOf(false) }
    Row(
        Modifier
            .border(BorderStroke(1.dp, colors.gray.c500), CircleShape)
            .semantics { stateDescription = valueText },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = { onValue(value - 1) }, enabled = value - 1 in range) {
            Icon(Icons.Outlined.Remove, contentDescription = stringResource(R.string.schedule_decrease, title))
        }
        Box {
            Text(
                valueText,
                style = GeistType.button14,
                color = colors.primary,
                modifier = Modifier
                    .widthIn(min = 56.dp)
                    .then(
                        if (units.isNotEmpty()) {
                            Modifier.clickable(role = Role.DropdownList) { open = true }
                        } else {
                            Modifier
                        },
                    )
                    .padding(vertical = GeistSpacing.space2),
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            )
            if (units.isNotEmpty()) {
                DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    units.forEach { (unit, label) ->
                        DropdownMenuItem(text = { Text(label) }, onClick = {
                            open = false
                            onUnit(unit)
                        })
                    }
                }
            }
        }
        IconButton(onClick = { onValue(value + 1) }, enabled = value + 1 in range) {
            Icon(Icons.Outlined.Add, contentDescription = stringResource(R.string.schedule_increase, title))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PreferredTimeDialog(hour: Int, minute: Int, onDismiss: () -> Unit, onPick: (Int, Int) -> Unit) {
    val context = LocalContext.current
    val picker = rememberTimePickerState(initialHour = hour, initialMinute = minute, is24Hour = DateFormat.is24HourFormat(context))
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.schedule_preferred_time)) },
        text = { TimePicker(state = picker) },
        confirmButton = { TextButton(onClick = { onPick(picker.hour, picker.minute) }) { Text(stringResource(R.string.composer_done)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StartDateDialog(epochDay: Long, onDismiss: () -> Unit, onPick: (Long) -> Unit) {
    val picker = rememberDatePickerState(initialSelectedDateMillis = epochDay * MILLIS_PER_DAY)
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(enabled = picker.selectedDateMillis != null, onClick = {
                val millis = picker.selectedDateMillis
                if (millis == null) onDismiss() else onPick(Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate().toEpochDay())
            }) { Text(stringResource(R.string.composer_done)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    ) { HealthDatePicker(state = picker) }
}

private const val MILLIS_PER_DAY = 86_400_000L

@Composable
private fun countText(count: Int, unit: ScheduledProfileCadenceUnit): String = pluralStringResource(
    when (unit) {
        ScheduledProfileCadenceUnit.DAY -> R.plurals.schedule_count_days
        ScheduledProfileCadenceUnit.WEEK -> R.plurals.schedule_count_weeks
        ScheduledProfileCadenceUnit.MONTH -> R.plurals.schedule_count_months
    },
    count,
    count,
)

@Composable
private fun unitLabel(unit: ScheduledProfileCadenceUnit): String = stringResource(
    when (unit) {
        ScheduledProfileCadenceUnit.DAY -> R.string.a11y_profiles_days
        ScheduledProfileCadenceUnit.WEEK -> R.string.a11y_profiles_weeks
        ScheduledProfileCadenceUnit.MONTH -> R.string.a11y_profiles_months
    },
)

/** The preferred time in the user's clock format. */
@Composable
internal fun clockText(hour: Int, minute: Int): String {
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val pattern = DateFormat.getBestDateTimePattern(locale, if (DateFormat.is24HourFormat(context)) "Hm" else "hm")
    return LocalTime.of(hour, minute).format(DateTimeFormatter.ofPattern(pattern, locale))
}

/** "Oct 19" or "Oct 19 – Oct 20": the days a pending recovery still holds; null when unknown. */
@Composable
private fun pendingRecoveryRange(entry: ScheduledProfileEntry): String? {
    val (first, last) = AutomationFacts.pendingRecoveryDays(entry) ?: return null
    val locale = LocalConfiguration.current.locales[0]
    val sameYear = first.year == LocalDate.now().year && last.year == LocalDate.now().year
    val formatter = DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, if (sameYear) "MMMd" else "yMMMd"), locale)
    return if (first == last) first.format(formatter) else "${first.format(formatter)} – ${last.format(formatter)}"
}
