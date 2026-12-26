package com.healthmd.presentation.schedule.myselfmd

import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import android.text.format.DateUtils
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import java.time.format.FormatStyle
import java.time.format.DateTimeFormatter
import java.time.ZoneOffset
import java.time.LocalDate
import com.healthmd.data.myselfmd.MyselfMdHistoryRange
import com.healthmd.data.myselfmd.MyselfMdHistory
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SegmentedButton
import com.healthmd.data.myselfmd.MyselfMdConnectionRecord
import com.healthmd.data.myselfmd.MyselfMdService
import com.healthmd.domain.automationrun.AutomationRun
import com.healthmd.presentation.common.PrimaryButton
import com.healthmd.presentation.settings.SettingsFieldRow
import com.healthmd.presentation.settings.SettingsGroupHeading
import com.healthmd.presentation.settings.groupRowShape
import com.healthmd.presentation.theme.GeistRadii
import com.healthmd.presentation.theme.GeistSizes
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors
import java.time.Instant

/** Test tags, named after the iOS accessibility identifiers. */
object MyselfMdTags {
    const val CONNECT_SHEET = "myselfmd.connect"
    const val CONNECT_TITLE = "myselfmd.connect.title"
    const val CONNECT_GOOGLE = "myselfmd.connect.google"
    const val CONNECT_ERROR = "myselfmd.connect.error"
    const val CONNECT_GUARDIAN = "myselfmd.connect.guardian"
    const val CONNECT_PRIVACY = "myselfmd.connect.privacy"
    const val CONNECT_CANCEL = "myselfmd.connect.cancel"
    const val ACCOUNT = "automation.output.myselfmd.account"
    const val SIGN_IN = "automation.output.myselfmd.signIn"
    const val FORMAT = "automation.output.myselfmd.format"
    const val STOP = "automation.output.myselfmd.stop"
    const val HISTORY_PREFIX = "automation.output.myselfmd.history."
    const val HISTORY_NOTE = "automation.output.myselfmd.historyNote"
    const val HISTORY_STATUS = "automation.output.myselfmd.historyStatus"
    const val STOP_CONFIRM = "automation.output.myselfmd.stop.confirm"
    const val STOP_OPEN_STORAGE = "automation.output.myselfmd.stop.openStorage"
    const val RECENT_RUNS = "automation.recentRuns"
    fun run(index: Int) = "automation.run.$index"
    fun runFix(index: Int) = "automation.run.$index.fix"
}

/** Opens a myself.md web page in a Custom Tab (the browser if Custom Tabs aren't available). */
fun openMyselfMdPage(context: Context, url: String) {
    val uri = Uri.parse(url)
    try {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, uri)
    } catch (_: ActivityNotFoundException) {
        runCatching { context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, uri)) }
    }
}

/**
 * "Connect to myself.md" (iOS `GlassMyselfMdConnectSheet`): what myself.md does with the data,
 * then Google sign-in in a Custom Tab. Closes itself once the connection is saved.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MyselfMdConnectSheet(
    profileId: String,
    profileName: String,
    viewModel: MyselfMdViewModel,
    onDismiss: (connected: Boolean) -> Unit,
) {
    val colors = LocalGeistColors.current
    val context = LocalContext.current
    val state by viewModel.connect.collectAsStateWithLifecycle()
    val isMine = state.profileId == profileId
    // Opened by the connector; a return without the redirect means the page was closed.
    var signInPageOpen by remember { mutableStateOf(false) }
    var leftApp by remember { mutableStateOf(false) }
    LaunchedEffect(viewModel) {
        viewModel.authorizationLaunches.collect { url ->
            try {
                CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, Uri.parse(url))
                signInPageOpen = true
                leftApp = false
            } catch (_: ActivityNotFoundException) {
                viewModel.signInPageClosed()
            }
        }
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> if (signInPageOpen) leftApp = true
                Lifecycle.Event.ON_RESUME -> if (signInPageOpen && leftApp) {
                    signInPageOpen = false
                    leftApp = false
                    // The redirect, when it came, completed the sign-in before this resume.
                    viewModel.signInPageClosed()
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(state.connected, isMine) {
        if (isMine && state.connected) {
            viewModel.dismissConnect()
            onDismiss(true)
        }
    }
    val close = {
        viewModel.dismissConnect()
        onDismiss(false)
    }
    ModalBottomSheet(
        onDismissRequest = close,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.gray.c200,
        modifier = Modifier.testTag(MyselfMdTags.CONNECT_SHEET),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = GeistSpacing.space4, end = GeistSpacing.space4, bottom = GeistSpacing.space6),
            verticalArrangement = Arrangement.spacedBy(GeistSpacing.space4),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.myselfmd_connect_title),
                    style = GeistType.heading24,
                    color = colors.primary,
                    modifier = Modifier.weight(1f).semantics { heading() }.testTag(MyselfMdTags.CONNECT_TITLE),
                )
                TextButton(onClick = close, modifier = Modifier.testTag(MyselfMdTags.CONNECT_CANCEL)) {
                    Text(stringResource(R.string.cancel), style = GeistType.button14)
                }
            }
            Text(stringResource(R.string.myselfmd_connect_intro), style = GeistType.copy16, color = colors.primary)
            Column(verticalArrangement = Arrangement.spacedBy(GeistSpacing.space3)) {
                ConnectPoint(R.string.myselfmd_connect_encrypted_title, R.string.myselfmd_connect_encrypted_body)
                ConnectPoint(R.string.myselfmd_connect_shared_title, R.string.myselfmd_connect_shared_body)
                ConnectPoint(R.string.myselfmd_connect_sensitive_title, R.string.myselfmd_connect_sensitive_body)
            }
            val connecting = isMine && state.isConnecting
            PrimaryButton(
                text = stringResource(
                    when {
                        connecting -> R.string.myselfmd_connect_connecting
                        // Staging has no Google sign-in; its own page offers the reviewer sign-in.
                        !MyselfMdService.usesProductionServer -> R.string.myselfmd_connect_staging
                        else -> R.string.myselfmd_connect_google
                    },
                ),
                onClick = { viewModel.connect(profileId, profileName) },
                enabled = !connecting,
                isLoading = connecting,
                modifier = Modifier.fillMaxWidth().testTag(MyselfMdTags.CONNECT_GOOGLE),
            )
            val error = state.error.takeIf { isMine }
            if (error != null) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(GeistRadii.listGroup))
                        .background(colors.tertiaryContainer)
                        .padding(GeistSpacing.space4)
                        .testTag(MyselfMdTags.CONNECT_ERROR),
                    verticalArrangement = Arrangement.spacedBy(GeistSpacing.space2),
                ) {
                    Text(stringResource(error.message()), style = GeistType.copy14, color = colors.onTertiaryContainer)
                    if (error == MyselfMdConnectError.CONSENT_REQUIRED) {
                        TextButton(
                            onClick = { openMyselfMdPage(context, MyselfMdService.familyUrl().toString()) },
                            modifier = Modifier.testTag(MyselfMdTags.CONNECT_GUARDIAN),
                        ) { Text(stringResource(R.string.myselfmd_connect_guardian), style = GeistType.button14) }
                    }
                }
            }
            Text(stringResource(R.string.myselfmd_connect_footnote), style = GeistType.copy13, color = colors.secondary)
            TextButton(
                onClick = { openMyselfMdPage(context, PRIVACY_URL) },
                modifier = Modifier.testTag(MyselfMdTags.CONNECT_PRIVACY),
            ) { Text(stringResource(R.string.myselfmd_connect_privacy), style = GeistType.button14) }
        }
    }
}

private const val PRIVACY_URL = "https://healthmd.app/privacy-policy.html"

@Composable
private fun ConnectPoint(title: Int, body: Int) {
    val colors = LocalGeistColors.current
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(stringResource(title), style = GeistType.label16, color = colors.primary)
        Text(stringResource(body), style = GeistType.copy14, color = colors.secondary)
    }
}

private fun MyselfMdConnectError.message(): Int = when (this) {
    MyselfMdConnectError.SIGN_IN_FAILED -> R.string.myselfmd_error_sign_in_failed
    MyselfMdConnectError.PURCHASE_REQUIRED -> R.string.myselfmd_error_purchase_required
    MyselfMdConnectError.CONSENT_REQUIRED -> R.string.myselfmd_error_consent_required
    MyselfMdConnectError.STORE_UNAVAILABLE -> R.string.myselfmd_error_store_unavailable
    MyselfMdConnectError.INVALID_RESPONSE -> R.string.myselfmd_error_invalid_response
    MyselfMdConnectError.NETWORK -> R.string.myselfmd_error_network
}

/**
 * The Output page with myself.md chosen (iOS `GlassMyselfMdOutputSection`): the account, the fixed
 * records format, the resend rule, and Stop sending. Folder, files and overwrite settings don't
 * apply and aren't shown.
 */
@Composable
fun MyselfMdOutputSection(
    record: MyselfMdConnectionRecord?,
    onSignIn: () -> Unit,
    onStopSending: () -> Unit,
    onHistoryRange: (MyselfMdHistoryRange) -> Unit = {},
) {
    val colors = LocalGeistColors.current
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(groupRowShape(0, 2))
                .background(colors.background200)
                .clickable(enabled = record == null || record.isSignedOut, role = Role.Button, onClick = onSignIn)
                .heightIn(min = GeistSizes.minimumTouchTarget)
                .padding(horizontal = GeistSpacing.space4, vertical = GeistSpacing.space3)
                .testTag(if (record == null || record.isSignedOut) MyselfMdTags.SIGN_IN else MyselfMdTags.ACCOUNT),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space2),
        ) {
            Text(stringResource(R.string.myselfmd_output_account), style = GeistType.label16, color = colors.primary, modifier = Modifier.weight(1f))
            when {
                record == null -> {
                    Text(stringResource(R.string.myselfmd_output_not_connected), style = GeistType.label14, color = colors.secondary)
                    Text(stringResource(R.string.myselfmd_output_connect), style = GeistType.button14, color = colors.brandPrimary)
                }
                record.isSignedOut -> {
                    Text(stringResource(R.string.myselfmd_output_signed_out), style = GeistType.label14, color = colors.error)
                    Text(stringResource(R.string.myselfmd_output_sign_in), style = GeistType.button14, color = colors.brandPrimary)
                }
                else -> Column(horizontalAlignment = Alignment.End) {
                    if (record.accountLabel.isNotBlank()) {
                        Text(record.accountLabel, style = GeistType.label14, color = colors.primary)
                    }
                    Text(stringResource(R.string.myselfmd_output_connected), style = GeistType.copy13, color = colors.success)
                }
            }
        }
        Row(
            Modifier
                .fillMaxWidth()
                .clip(groupRowShape(1, 2))
                .background(colors.background200)
                .heightIn(min = GeistSizes.minimumTouchTarget)
                .padding(horizontal = GeistSpacing.space4, vertical = GeistSpacing.space3)
                .testTag(MyselfMdTags.FORMAT),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.myselfmd_output_format), style = GeistType.label16, color = colors.primary)
                Text(stringResource(R.string.myselfmd_output_format_fixed), style = GeistType.copy13, color = colors.secondary)
            }
            Text(stringResource(R.string.myselfmd_output_format_records), style = GeistType.label14, color = colors.secondary)
        }
    }

    if (record != null) {
        SettingsGroupHeading(stringResource(R.string.myselfmd_history_title))
        SettingsFieldRow(shape = groupRowShape(0, 1)) {
            Column(verticalArrangement = Arrangement.spacedBy(GeistSpacing.space2)) {
                if (record.historyQueuedAtMillis != null) {
                    Text(
                        myselfMdHistoryStatus(record),
                        style = GeistType.copy14,
                        color = colors.secondary,
                        modifier = Modifier.testTag(MyselfMdTags.HISTORY_STATUS),
                    )
                } else {
                    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                        val ranges = MyselfMdHistoryRange.entries
                        ranges.forEachIndexed { index, range ->
                            SegmentedButton(
                                selected = record.historyRange == range,
                                onClick = { onHistoryRange(range) },
                                shape = SegmentedButtonDefaults.itemShape(index, ranges.size),
                                icon = {},
                                colors = SegmentedButtonDefaults.colors(
                                    activeContainerColor = colors.secondaryContainer,
                                    activeContentColor = colors.onSecondaryContainer,
                                    inactiveContentColor = colors.primary,
                                    activeBorderColor = colors.gray.c700,
                                    inactiveBorderColor = colors.gray.c700,
                                ),
                                modifier = Modifier
                                    .heightIn(min = GeistSizes.minimumTouchTarget)
                                    .testTag(MyselfMdTags.HISTORY_PREFIX + range.name.lowercase()),
                            ) { Text(stringResource(range.titleRes()), style = GeistType.button14, maxLines = 1) }
                        }
                    }
                    Text(
                        myselfMdHistoryFootnote(record.historyRange),
                        style = GeistType.copy13,
                        color = colors.secondary,
                        modifier = Modifier.testTag(MyselfMdTags.HISTORY_NOTE),
                    )
                }
            }
        }
    }

    SettingsGroupHeading(stringResource(R.string.myselfmd_output_resend_title))
    SettingsFieldRow(shape = groupRowShape(0, 1)) {
        Text(stringResource(R.string.myselfmd_output_resend_body), style = GeistType.copy14, color = colors.secondary)
    }
    Text(
        stringResource(R.string.myselfmd_output_files_note),
        style = GeistType.copy13,
        color = colors.secondary,
        modifier = Modifier.padding(start = GeistSpacing.space4, end = GeistSpacing.space4, top = GeistSpacing.space3),
    )
    if (record != null) {
        Row(
            Modifier
                .padding(top = GeistSpacing.space6)
                .fillMaxWidth()
                .clip(groupRowShape(0, 1))
                .background(colors.background200)
                .clickable(role = Role.Button, onClick = onStopSending)
                .heightIn(min = 56.dp)
                .padding(horizontal = GeistSpacing.space4)
                .testTag(MyselfMdTags.STOP),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
        ) {
            Text(stringResource(R.string.myselfmd_output_stop), style = GeistType.label16, color = colors.error)
        }
    }
}

private fun MyselfMdHistoryRange.titleRes(): Int = when (this) {
    MyselfMdHistoryRange.NONE -> R.string.myselfmd_history_none
    MyselfMdHistoryRange.MONTH -> R.string.myselfmd_history_month
    MyselfMdHistoryRange.YEAR -> R.string.myselfmd_history_year
    MyselfMdHistoryRange.EVERYTHING -> R.string.myselfmd_history_everything
}

/** What the first run will add: the range ending yesterday, newest first. */
@Composable
private fun myselfMdHistoryFootnote(range: MyselfMdHistoryRange): String {
    val days = range.lookbackDays ?: return stringResource(R.string.myselfmd_history_note_everything)
    if (days == 0) return stringResource(R.string.myselfmd_history_note_none)
    val end = LocalDate.now().minusDays(1)
    val start = end.minusDays((days - 1).toLong())
    return stringResource(R.string.myselfmd_history_note_range, formatDayRange(LocalContext.current, start, end))
}

/** Where queued history stands: days left, done, or nothing to send. */
@Composable
private fun myselfMdHistoryStatus(record: MyselfMdConnectionRecord): String {
    val from = record.historyFromDate ?: return stringResource(R.string.myselfmd_history_status_nothing)
    val fromText = from.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
    val next = record.historyNextDate ?: return stringResource(R.string.myselfmd_history_status_done, fromText)
    val left = MyselfMdHistory.remainingDayCount(next, from)
    return pluralStringResource(R.plurals.myselfmd_history_status_sending, left, fromText, left)
}

/** "Nov 22 – Dec 21, 2026" in the device's locale. */
private fun formatDayRange(context: Context, start: LocalDate, end: LocalDate): String {
    fun noonUtc(day: LocalDate) = day.atTime(12, 0).toInstant(ZoneOffset.UTC).toEpochMilli()
    return DateUtils.formatDateRange(
        context, noonUtc(start), noonUtc(end),
        DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_YEAR or DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_UTC,
    )
}

/** "Stop sending to myself.md?": revoke and go back to [nextDestination]; cloud data stays. */
@Composable
fun MyselfMdStopSendingDialog(
    nextDestination: String,
    onStop: () -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val colors = LocalGeistColors.current
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.myselfmd_stop_title)) },
        text = { Text(stringResource(R.string.myselfmd_stop_message, nextDestination)) },
        confirmButton = {
            Column(horizontalAlignment = Alignment.End) {
                TextButton(onClick = onStop, modifier = Modifier.testTag(MyselfMdTags.STOP_CONFIRM)) {
                    Text(stringResource(R.string.myselfmd_stop_confirm), color = colors.error)
                }
                TextButton(
                    onClick = { openMyselfMdPage(context, MyselfMdService.appsAndStorageUrl().toString()) },
                    modifier = Modifier.testTag(MyselfMdTags.STOP_OPEN_STORAGE),
                ) { Text(stringResource(R.string.myselfmd_stop_open_storage)) }
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
            }
        },
    )
}

/**
 * "Recent runs" on an automation (iOS `AutomationRecentRunsSection`): the newest runs with what
 * was sent and, for a run that stopped, its fix. Hidden until there is a run.
 */
@Composable
fun AutomationRecentRunsSection(
    runs: List<AutomationRun>,
    onSignIn: () -> Unit,
    onRunNow: () -> Unit,
    nowMillis: Long = System.currentTimeMillis(),
) {
    if (runs.isEmpty()) return
    val colors = LocalGeistColors.current
    val context = LocalContext.current
    SettingsGroupHeading(stringResource(R.string.automation_recent_runs), Modifier.testTag(MyselfMdTags.RECENT_RUNS))
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        runs.forEachIndexed { index, run ->
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(groupRowShape(index, runs.size))
                    .background(colors.background200)
                    .padding(horizontal = GeistSpacing.space4, vertical = GeistSpacing.space3)
                    .testTag(MyselfMdTags.run(index)),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(runTitle(run), style = GeistType.label16, color = colors.primary)
                Text(runSubtitle(run, nowMillis), style = GeistType.copy13, color = colors.secondary)
                val fix = when (run.fix) {
                    AutomationRun.Fix.SIGN_IN -> R.string.automation_run_fix_sign_in to onSignIn
                    AutomationRun.Fix.MANAGE_STORAGE -> R.string.automation_run_fix_manage_storage to {
                        openMyselfMdPage(context, MyselfMdService.appsAndStorageUrl().toString())
                    }
                    AutomationRun.Fix.ASK_GUARDIAN -> R.string.automation_run_fix_ask_guardian to {
                        openMyselfMdPage(context, MyselfMdService.familyUrl().toString())
                    }
                    // Never a purchase or a link to buy: Apps and storage on myself.md.
                    AutomationRun.Fix.OPEN_APPS_AND_STORAGE -> R.string.automation_run_fix_open_apps_and_storage to {
                        openMyselfMdPage(context, MyselfMdService.appsAndStorageUrl().toString())
                    }
                    AutomationRun.Fix.RETRY -> R.string.automation_run_fix_retry to onRunNow
                    AutomationRun.Fix.NONE -> null
                }
                if (fix != null && index == 0) {
                    // Only the newest run offers its fix: older ones are history.
                    TextButton(onClick = fix.second, modifier = Modifier.testTag(MyselfMdTags.runFix(index))) {
                        Text(stringResource(fix.first), style = GeistType.button14, color = colors.brandPrimary)
                    }
                }
            }
        }
    }
}

@Composable
private fun runTitle(run: AutomationRun): String = when (run.outcome) {
    AutomationRun.Outcome.SENT -> pluralStringResource(R.plurals.automation_run_sent, run.sentDayCount, run.sentDayCount)
    AutomationRun.Outcome.PARTIAL ->
        stringResource(R.string.automation_run_sent_partial, run.sentDayCount, run.sentDayCount + run.unsentDayCount)
    AutomationRun.Outcome.STORAGE_FULL -> stringResource(R.string.automation_run_storage_full)
    AutomationRun.Outcome.SIGNED_OUT -> stringResource(R.string.automation_run_signed_out)
    AutomationRun.Outcome.CONSENT_REQUIRED -> stringResource(R.string.automation_run_consent_required)
    AutomationRun.Outcome.HISTORY_LIMIT -> stringResource(R.string.automation_run_history_limit)
    AutomationRun.Outcome.FAILED -> stringResource(R.string.automation_run_failed)
    AutomationRun.Outcome.NOTHING_TO_SEND -> stringResource(R.string.automation_run_nothing)
}

@Composable
private fun runSubtitle(run: AutomationRun, nowMillis: Long): String {
    val finished = runCatching { Instant.parse(run.finishedAt).toEpochMilli() }.getOrNull()
    val whenText = when {
        finished == null -> run.finishedAt
        // DateUtils would say "0 minutes ago".
        nowMillis - finished < DateUtils.MINUTE_IN_MILLIS -> stringResource(R.string.automation_run_just_now)
        else -> DateUtils.getRelativeTimeSpanString(finished, nowMillis, DateUtils.MINUTE_IN_MILLIS).toString()
    }
    return when (run.outcome) {
        AutomationRun.Outcome.SIGNED_OUT -> stringResource(R.string.automation_run_when_signed_out, whenText)
        AutomationRun.Outcome.STORAGE_FULL -> stringResource(R.string.automation_run_when_storage_full, whenText)
        AutomationRun.Outcome.CONSENT_REQUIRED -> stringResource(R.string.automation_run_when_consent_required, whenText)
        AutomationRun.Outcome.HISTORY_LIMIT -> stringResource(R.string.automation_run_when_history_limit, whenText)
        AutomationRun.Outcome.PARTIAL, AutomationRun.Outcome.FAILED -> stringResource(R.string.automation_run_when_retry, whenText)
        AutomationRun.Outcome.SENT, AutomationRun.Outcome.NOTHING_TO_SEND -> whenText
    }
}

