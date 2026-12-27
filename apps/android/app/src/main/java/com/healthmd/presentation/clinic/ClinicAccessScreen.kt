package com.healthmd.presentation.clinic

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material.icons.outlined.MedicalServices
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import com.healthmd.data.billing.ClinicSponsorshipStatus
import com.healthmd.data.clinicsync.ClinicSyncState
import com.healthmd.domain.billing.ClinicInvitationLinks
import com.healthmd.presentation.common.PrimaryButton
import com.healthmd.presentation.common.SubScreen
import com.healthmd.presentation.diagnostics.ToolConfirmDialog
import com.healthmd.presentation.diagnostics.ToolFieldRow
import com.healthmd.presentation.diagnostics.ToolGroupFooter
import com.healthmd.presentation.diagnostics.ToolGroupHeading
import com.healthmd.presentation.diagnostics.ToolNote
import com.healthmd.presentation.diagnostics.ToolRows
import com.healthmd.presentation.diagnostics.ToolSwitchRow
import com.healthmd.presentation.theme.*

/**
 * Settings › Clinic access (design: clinic_access, sharing_off, disconnect_confirm, disconnected,
 * sponsorship_ended, link_pending). Without a membership it takes a typed code, which opens the
 * same preview as a link.
 */
@Composable
fun ClinicAccessScreen(
    onDone: () -> Unit,
    viewModel: ClinicAccessViewModel = hiltViewModel(),
    onOpenInvitation: (String) -> Unit = {},
    onOpenManaged: () -> Unit = {},
    onSeePlans: (() -> Unit)? = null,
) {
    val status by viewModel.status.collectAsStateWithLifecycle()
    val busy by viewModel.busy.collectAsStateWithLifecycle()
    val error by viewModel.error.collectAsStateWithLifecycle()
    val disconnectedFrom by viewModel.disconnected.collectAsStateWithLifecycle()
    val colors = LocalGeistColors.current

    LaunchedEffect(Unit) { viewModel.refresh() }
    // Also shown at the app root before navigation exists, so it paints its own page surface.
    SubScreen(
        title = stringResource(R.string.m3_tools_clinic_title),
        onBack = onDone,
        modifier = Modifier.background(colors.background100).statusBarsPadding().navigationBarsPadding().clinicTestTags(),
    ) {
        val ended = status.ended
        when {
            disconnectedFrom != null -> ClinicStatusPage("clinic.disconnected", ClinicIcon.PAUSE, ClinicTone.PLAIN,
                stringResource(R.string.clinic_connection_disconnected_title, disconnectedFrom.orEmpty()),
                stringResource(R.string.clinic_connection_disconnected_body),
                primary = stringResource(R.string.clinic_connection_done) to { viewModel.dismissDisconnected(); onDone() })
            ended != null && !status.active -> ClinicStatusPage("clinic.ended", ClinicIcon.PAUSE, ClinicTone.WARN,
                stringResource(R.string.clinic_connection_ended_title, ended.clinicName),
                stringResource(R.string.clinic_connection_ended_body, ended.clinicName, localDate(ended.atMilliseconds)),
                primary = stringResource(R.string.clinic_connection_done) to { viewModel.dismissEnded(); onDone() },
                secondary = onSeePlans?.let { see -> stringResource(R.string.clinic_connection_see_plans) to { viewModel.dismissEnded(); see() } },
            ) {
                val grace = status.grace
                grace?.let { ClinicGraceBanner(it) }
                ClinicGroup(null, rows = listOf(
                    { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_ended_sending, ended.clinicName),
                        stringResource(R.string.clinic_connection_ended_stopped), "clinic.row.sending") },
                    { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_ended_plan),
                        grace?.let { stringResource(R.string.clinic_connection_ended_plan_grace, it.clinicName, localDate(it.endsAtMilliseconds)) }
                            ?: stringResource(R.string.clinic_connection_ended_free), "clinic.row.plan") },
                    { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_ended_data),
                        stringResource(R.string.clinic_connection_ended_data_value), "clinic.row.yourData") },
                ))
            }
            status.storageUnavailable -> ClinicPage("clinic.access.unavailable") {
                ToolNote(stringResource(R.string.m3_tools_clinic_storage_unavailable), Modifier.padding(top = GeistSpacing.space4), error = true)
            }
            status.enrollmentPending -> ClinicPendingPage(onRetry = viewModel::resumeEnrollment, busy = busy)
            status.active -> Connected(status, viewModel, busy, onOpenManaged)
            status.configured -> InvitationEntry(busy, onOpenInvitation, status.grace)
            else -> ClinicPage("clinic.access.notConfigured") {
                ToolNote(stringResource(R.string.m3_tools_clinic_not_configured), Modifier.padding(top = GeistSpacing.space4))
            }
        }
        if (error) ToolNote(stringResource(R.string.m3_tools_clinic_error),
            Modifier.align(Alignment.BottomCenter).padding(GeistSpacing.space4).testTag("clinic-access-message"), error = true)
    }
}

@Composable
private fun InvitationEntry(busy: Boolean, onOpenInvitation: (String) -> Unit, grace: com.healthmd.domain.billing.ClinicGrace?) {
    var code by remember { mutableStateOf("") }
    val shape = RoundedCornerShape(GeistRadii.small)
    ClinicPage("clinic.access.invitation") {
        grace?.let { ClinicGraceBanner(it) }
        Text(stringResource(R.string.m3_tools_clinic_intro), style = GeistType.copy14, color = LocalGeistColors.current.secondary,
            modifier = Modifier.padding(horizontal = GeistSpacing.space4))
        ToolGroupHeading(stringResource(R.string.m3_tools_clinic_invitation))
        ToolRows(listOf { rowShape ->
            ToolFieldRow(rowShape) {
                OutlinedTextField(code, { code = it.trim() }, label = { Text(stringResource(R.string.m3_tools_clinic_invitation_code)) },
                    visualTransformation = PasswordVisualTransformation(), enabled = !busy,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
                    modifier = Modifier.fillMaxWidth().testTag("clinic-invitation-code"), shape = shape)
            }
        })
        PrimaryButton(stringResource(R.string.clinic_connection_review_code), onClick = { onOpenInvitation(code); code = "" },
            enabled = ClinicInvitationLinks.isCode(code) && !busy,
            modifier = Modifier.padding(top = GeistSpacing.space4).testTag("clinic-accept-invitation"))
    }
}

@Composable
private fun Connected(status: ClinicSponsorshipStatus, viewModel: ClinicAccessViewModel, busy: Boolean, onOpenManaged: () -> Unit) {
    val name = status.clinicName ?: stringResource(R.string.m3_tools_clinic_fallback_name)
    val policy = status.policy
    val syncState by viewModel.syncRequestState.collectAsStateWithLifecycle()
    val lastSent by viewModel.lastSent.collectAsStateWithLifecycle()
    val nextSend by viewModel.nextSend.collectAsStateWithLifecycle()
    var confirmDisconnect by remember { mutableStateOf(false) }
    var confirmSharing by remember { mutableStateOf(false) }
    var uploadToken by remember { mutableStateOf("") }
    // Re-consent asks Health Connect for the policy's types (a changed policy may add one, S10).
    val healthPermissions = rememberLauncherForActivityResult(
        remember { androidx.health.connect.client.PermissionController.createRequestPermissionResultContract() }) { }
    // Android 13+ asks for notification permission before a sync request doorbell is created.
    val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        viewModel.setSyncRequests(true)
    }
    ClinicPage("clinic.access") {
        ClinicHeadline(name, eyebrow = endpointHost(status.endpoint))
        if (!status.sharingAuthorized) ClinicBanner(stringResource(R.string.clinic_connection_access_sharing_off, name), ClinicTone.WARN)
        if (policy == null) ClinicBanner(stringResource(R.string.clinic_connection_access_policy_missing, name), ClinicTone.PLAIN)

        ClinicGroup(stringResource(R.string.clinic_connection_access_status), rows = listOf(
            { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_access_last_sent),
                lastSent?.let { relativeDateTime(it) } ?: stringResource(R.string.clinic_connection_access_not_yet), "clinic.row.lastSent") },
            { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_access_next),
                nextSend?.let { relativeDateTime(it) } ?: stringResource(R.string.clinic_connection_access_paused), "clinic.row.next") },
            { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_access_access),
                stringResource(R.string.clinic_connection_access_paid_by, name), "clinic.row.access") },
        ))

        val choices = buildList<@Composable (androidx.compose.ui.graphics.Shape) -> Unit> {
            add { shape ->
                ToolSwitchRow(shape, stringResource(R.string.clinic_connection_access_share_with, name), status.sharingAuthorized,
                    enabled = !busy, tag = "clinic.sharing",
                    onCheckedChange = { on -> if (on) confirmSharing = true else viewModel.setSharing(false) })
            }
            // The v1 doorbell is offered only when the clinic's policy allows refresh requests.
            if (viewModel.syncRequestsAvailable && (if (policy == null) !status.policyIssued else policy.refreshRequests)) {
                val syncEnabled = syncState == ClinicSyncState.Enabled
                add { shape ->
                    ToolSwitchRow(shape, stringResource(R.string.clinic_connection_access_refresh_requests), syncEnabled,
                        enabled = syncState != ClinicSyncState.Updating && (syncEnabled || status.sharingAuthorized),
                        // With a policy, Android sends in the background; a v1 clinic keeps tap-to-send.
                        subtitle = stringResource(if (policy != null) R.string.clinic_connection_access_background_sub
                            else R.string.clinic_connection_access_refresh_requests_sub, name),
                        tag = "clinic.refreshRequests",
                        onCheckedChange = { enable ->
                            if (enable && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                            } else viewModel.setSyncRequests(enable)
                        })
                }
            }
        }
        ClinicGroup(stringResource(R.string.clinic_connection_access_choices), rows = choices)
        if (!viewModel.syncRequestsAvailable && policy?.refreshRequests == true) {
            ToolNote(stringResource(R.string.m3_tools_clinic_sync_push_unavailable),
                Modifier.padding(top = GeistSpacing.space3).testTag("clinic-sync-requests-message"))
        }
        (syncState as? ClinicSyncState.Unavailable)?.let { unavailable ->
            ToolNote(stringResource(syncUnavailableMessage(unavailable.reason)),
                Modifier.padding(top = GeistSpacing.space3).testTag("clinic-sync-requests-message"))
        }

        if (policy != null) {
            ClinicGroup(stringResource(R.string.clinic_connection_access_what_sent), rows = listOf { shape ->
                ClinicValueRow(shape, stringResource(R.string.clinic_connection_when_value, localTime(status.effectiveSendAt.orEmpty())),
                    typeList(status.effectiveTypes), "clinic.row.whatSent", locked = !policy.patientMayChange, onClick = onOpenManaged)
            })
        } else if (!status.policyIssued) {
            // v1 clinic without a signed policy: the patient's own profile toward the clinic endpoint.
            // Never for a revision-2 clinic, even when its policy fails to verify (S3).
            ClinicGroup(null, stringResource(R.string.m3_tools_clinic_upload_token_description), listOf { rowShape ->
                ToolFieldRow(rowShape) {
                    OutlinedTextField(uploadToken, { uploadToken = it }, label = { Text(stringResource(R.string.m3_tools_clinic_upload_token)) },
                        visualTransformation = PasswordVisualTransformation(), enabled = !busy,
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
                        modifier = Modifier.fillMaxWidth().testTag("clinic-upload-token"), shape = RoundedCornerShape(GeistRadii.small))
                }
            })
            PrimaryButton(stringResource(R.string.m3_tools_clinic_use_destination),
                onClick = { viewModel.useDestination(uploadToken) { uploadToken = "" } },
                enabled = status.sharingAuthorized && !busy,
                modifier = Modifier.padding(top = GeistSpacing.space4).testTag("clinic-use-destination"))
        }

        OutlinedButton(
            onClick = { confirmDisconnect = true }, enabled = !busy,
            modifier = Modifier.fillMaxWidth().padding(top = GeistSpacing.space8).heightIn(min = GeistSizes.controlLarge)
                .testTag("clinic-disconnect"),
            shape = RoundedCornerShape(GeistRadii.full),
        ) {
            Text(stringResource(R.string.clinic_connection_disconnect, name), style = GeistType.button14,
                color = if (busy) LocalGeistColors.current.disabled else LocalGeistColors.current.error)
        }
    }
    if (confirmDisconnect) ToolConfirmDialog(
        icon = Icons.Outlined.LinkOff,
        title = stringResource(R.string.clinic_connection_disconnect_title, name),
        message = stringResource(R.string.clinic_connection_disconnect_body, name),
        confirm = stringResource(R.string.clinic_connection_disconnect_confirm),
        dismiss = stringResource(R.string.clinic_connection_keep),
        onDismiss = { confirmDisconnect = false },
        onConfirm = { confirmDisconnect = false; viewModel.disconnect() },
    )
    // Turning sharing back on is a new consent, bound to the current grant and policy.
    if (confirmSharing) ToolConfirmDialog(
        icon = Icons.Outlined.MedicalServices,
        title = stringResource(R.string.clinic_connection_access_share_with, name),
        message = stringResource(R.string.clinic_connection_review_consent, name),
        confirm = stringResource(R.string.clinic_connection_review_agree),
        dismiss = stringResource(R.string.clinic_connection_not_now),
        onDismiss = { confirmSharing = false },
        onConfirm = {
            confirmSharing = false
            viewModel.setSharing(true) { permissions ->
                if (!com.healthmd.testing.TestMode.isActive) runCatching { healthPermissions.launch(permissions) }
            }
        },
    )
}

@StringRes
private fun syncUnavailableMessage(reason: ClinicSyncState.Reason): Int = when (reason) {
    ClinicSyncState.Reason.SHARING_REQUIRED -> R.string.m3_tools_clinic_sync_sharing_required
    ClinicSyncState.Reason.PUSH_UNAVAILABLE -> R.string.m3_tools_clinic_sync_push_unavailable
    ClinicSyncState.Reason.NOTIFICATIONS_DENIED -> R.string.m3_tools_clinic_sync_notifications_denied
    ClinicSyncState.Reason.WAKE_SERVICE -> R.string.m3_tools_clinic_sync_wake_service
    ClinicSyncState.Reason.CLINIC_UNREACHABLE -> R.string.m3_tools_clinic_sync_clinic_unreachable
    ClinicSyncState.Reason.STORAGE -> R.string.m3_tools_clinic_sync_storage
    ClinicSyncState.Reason.NOT_ALLOWED -> R.string.clinic_connection_refresh_not_allowed
}

/** "Free access from <clinic> ends <date>": the clinic ended it; nothing is sent meanwhile. */
@Composable
private fun ClinicGraceBanner(grace: com.healthmd.domain.billing.ClinicGrace) {
    ClinicBanner(stringResource(R.string.clinic_connection_grace, grace.clinicName, localDate(grace.endsAtMilliseconds)),
        ClinicTone.INFO)
}
