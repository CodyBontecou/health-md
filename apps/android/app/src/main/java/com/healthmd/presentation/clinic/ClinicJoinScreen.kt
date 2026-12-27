package com.healthmd.presentation.clinic

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import com.healthmd.presentation.common.PrimaryButton
import com.healthmd.presentation.common.SubScreen
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors
import com.healthmd.testing.TestMode
import java.time.LocalTime

/**
 * Join a clinic from a link or a typed code (design: link_opening, link_review, link_permission,
 * joined, link_expired, link_used, link_pending). Nothing is created until Agree.
 */
@Composable
fun ClinicJoinScreen(
    onDone: () -> Unit,
    viewModel: ClinicJoinViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val colors = LocalGeistColors.current
    val permissionContract = remember { androidx.health.connect.client.PermissionController.createRequestPermissionResultContract() }
    val permissionLauncher = rememberLauncherForActivityResult(permissionContract) { viewModel.permissionsHandled() }
    val back: (() -> Unit)? = when (state) {
        is ClinicJoinState.Joined, ClinicJoinState.Opening -> null
        else -> onDone
    }
    SubScreen(
        title = stringResource(R.string.clinic_connection_join_title),
        onBack = back,
        modifier = Modifier.background(colors.background100).statusBarsPadding().navigationBarsPadding().clinicTestTags(),
    ) {
        when (val current = state) {
            ClinicJoinState.Opening -> Column(Modifier.fillMaxSize().testTag("clinic.join.opening"),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                CircularProgressIndicator(color = colors.brandPrimary)
                Text(stringResource(R.string.clinic_connection_opening_title), style = GeistType.heading20, color = colors.primary,
                    modifier = Modifier.padding(top = GeistSpacing.space6))
                Text(stringResource(R.string.clinic_connection_opening_body), style = GeistType.copy14, color = colors.secondary,
                    modifier = Modifier.padding(top = GeistSpacing.space2))
            }
            is ClinicJoinState.Review -> Review(current, onAgree = viewModel::agree, onNotNow = onDone)
            is ClinicJoinState.Permission -> ClinicPage("clinic.join.permission") {
                ClinicHeadline(
                    pluralStringResource(R.plurals.clinic_connection_permission_title, current.types.size, current.types.size),
                    body = stringResource(R.string.clinic_connection_permission_body))
                ClinicGroup(null, stringResource(R.string.clinic_connection_permission_footer), current.types.map { type ->
                    { shape -> ClinicValueRow(shape, stringResource(type.label()), null, "clinic.permission.${type.wireValue}") }
                })
                PrimaryButton(stringResource(R.string.clinic_connection_permission_continue), onClick = {
                    // Test mode never touches Health Connect: its scenario already decides the grant.
                    if (TestMode.isActive) viewModel.permissionsHandled()
                    else runCatching { permissionLauncher.launch(viewModel.requestedPermissions()) }
                        .onFailure { viewModel.permissionsHandled() }
                }, modifier = Modifier.padding(top = GeistSpacing.space8).testTag("clinic.primary"))
            }
            is ClinicJoinState.Joined -> {
                val uriHandler = LocalUriHandler.current
                val back = current.returnURL?.let { url ->
                    stringResource(R.string.clinic_connection_back_to, current.clinicName) to {
                        // Opens the browser; the link was verified (https, no user info/query) with the policy.
                        runCatching { uriHandler.openUri(url) }
                        onDone()
                    }
                }
                val later = runCatching { LocalTime.parse(current.sendAt).isAfter(LocalTime.now()) }.getOrDefault(false)
                ClinicStatusPage("clinic.join.joined", ClinicIcon.CHECK, ClinicTone.GOOD,
                    stringResource(R.string.clinic_connection_joined_title, current.clinicName),
                    stringResource(if (later) R.string.clinic_connection_joined_today else R.string.clinic_connection_joined_tomorrow,
                        localTime(current.sendAt)),
                    primary = back ?: (stringResource(R.string.clinic_connection_done) to onDone),
                    secondary = back?.let { stringResource(R.string.clinic_connection_done) to onDone }) {
                    ClinicGroup(null, rows = listOf(
                        { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_cost),
                            stringResource(R.string.clinic_connection_cost_value, current.clinicName), "clinic.row.cost") },
                        { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_sends),
                            stringResource(R.string.clinic_connection_when_value, localTime(current.sendAt)), "clinic.row.sends") },
                    ))
                }
            }
            ClinicJoinState.Expired -> ClinicStatusPage("clinic.join.expired", ClinicIcon.CLOCK, ClinicTone.WARN,
                stringResource(R.string.clinic_connection_expired_title), stringResource(R.string.clinic_connection_expired_body),
                primary = stringResource(R.string.clinic_connection_done) to onDone)
            ClinicJoinState.Used -> ClinicStatusPage("clinic.join.used", ClinicIcon.LOCK, ClinicTone.PLAIN,
                stringResource(R.string.clinic_connection_used_title), stringResource(R.string.clinic_connection_used_body),
                primary = stringResource(R.string.clinic_connection_done) to onDone)
            ClinicJoinState.Offline -> ClinicStatusPage("clinic.join.offline", ClinicIcon.OFFLINE, ClinicTone.WARN,
                stringResource(R.string.clinic_connection_offline_title), stringResource(R.string.clinic_connection_offline_body),
                primary = stringResource(R.string.clinic_connection_try_again) to viewModel::load,
                secondary = stringResource(R.string.clinic_connection_not_now) to onDone)
            is ClinicJoinState.SetupIncomplete -> ClinicStatusPage("clinic.join.setup", ClinicIcon.INFO, ClinicTone.PLAIN,
                stringResource(R.string.clinic_connection_setup_title),
                stringResource(R.string.clinic_connection_setup_body, current.clinicName),
                primary = stringResource(R.string.clinic_connection_done) to onDone)
            ClinicJoinState.Pending -> ClinicPendingPage(onRetry = viewModel::retryPending)
            is ClinicJoinState.LeaveFirst -> ClinicStatusPage("clinic.join.leaveFirst", ClinicIcon.INFO, ClinicTone.PLAIN,
                stringResource(R.string.clinic_connection_leave_first_title, current.clinicName),
                stringResource(R.string.clinic_connection_leave_first_body, current.clinicName),
                primary = stringResource(R.string.clinic_connection_done) to onDone)
        }
    }
}

/** Almost connected: the redeem did not finish; the saved enrollment is retried, never re-invited. */
@Composable
fun ClinicPendingPage(onRetry: () -> Unit, busy: Boolean = false) {
    ClinicStatusPage("clinic.pending", ClinicIcon.OFFLINE, ClinicTone.WARN,
        stringResource(R.string.clinic_connection_pending_title), stringResource(R.string.clinic_connection_pending_body),
        primary = stringResource(R.string.clinic_connection_try_again) to onRetry, busy = busy)
}

@Composable
private fun Review(state: ClinicJoinState.Review, onAgree: () -> Unit, onNotNow: () -> Unit) {
    val preview = state.preview
    val policy = requireNotNull(preview.policy)
    val colors = LocalGeistColors.current
    ClinicPage("clinic.join.review") {
        ClinicHeadline(stringResource(R.string.clinic_connection_review_title, preview.clinicName), eyebrow = preview.clinicName)
        if (state.changed) {
            ClinicBanner(stringResource(R.string.clinic_connection_policy_changed, preview.clinicName), ClinicTone.WARN,
                Modifier.testTag("clinic.review.changed"))
        }
        ClinicGroup(stringResource(R.string.clinic_connection_review_group, preview.clinicName),
            stringResource(R.string.clinic_connection_review_footer), listOf(
                { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_data), typeList(policy.data), "clinic.row.data") },
                { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_when),
                    stringResource(R.string.clinic_connection_when_value, localTime(policy.sendAt)), "clinic.row.when") },
                { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_sent_to),
                    preview.endpointHost ?: stringResource(R.string.clinic_connection_review_host_unknown, preview.clinicName),
                    "clinic.row.sentTo", mono = preview.endpointHost != null) },
                { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_cost),
                    stringResource(R.string.clinic_connection_cost_value, preview.clinicName), "clinic.row.cost") },
            ))
        Text(stringResource(R.string.clinic_connection_review_consent, preview.clinicName), style = GeistType.copy14,
            color = colors.secondary, modifier = Modifier.padding(top = GeistSpacing.space6, start = GeistSpacing.space4,
                end = GeistSpacing.space4).testTag("clinic.consent"))
        PrimaryButton(stringResource(R.string.clinic_connection_review_agree), onClick = onAgree, isLoading = state.joining,
            modifier = Modifier.padding(top = GeistSpacing.space6).testTag("clinic.primary"))
        Box(Modifier.fillMaxWidth().padding(top = GeistSpacing.space2), contentAlignment = Alignment.Center) {
            androidx.compose.material3.TextButton(onClick = onNotNow, enabled = !state.joining,
                modifier = Modifier.testTag("clinic.notNow")) {
                Text(stringResource(R.string.clinic_connection_not_now), style = GeistType.button14, color = colors.brandPrimary)
            }
        }
    }
}
