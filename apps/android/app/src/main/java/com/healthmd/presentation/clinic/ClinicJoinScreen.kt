package com.healthmd.presentation.clinic

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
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
import com.healthmd.domain.billing.ClinicDataCatalog
import com.healthmd.presentation.diagnostics.ToolRow
import com.healthmd.presentation.i18n.localizedDisplayName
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
    val askPermissions = rememberClinicPermissionRequest(viewModel::permissionsHandled)
    // "Choose what to send" is a page over the review; Back returns to the review.
    var choosing by rememberSaveable { mutableStateOf(false) }
    val picking = choosing && state is ClinicJoinState.Review
    BackHandler(enabled = picking) { choosing = false }
    val back: (() -> Unit)? = when (state) {
        is ClinicJoinState.Joined, ClinicJoinState.Opening -> null
        else -> if (picking) { { choosing = false } } else onDone
    }
    SubScreen(
        title = stringResource(R.string.clinic_connection_join_title),
        onBack = back,
        modifier = Modifier.background(colors.background100).statusBarsPadding().navigationBarsPadding().imePadding().clinicTestTags(),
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
            // A changed policy starts the review over, so its notice at the top is seen.
            is ClinicJoinState.Review -> if (picking) ClinicPage("clinic.join.choose") {
                ClinicHeadline(stringResource(R.string.clinic_connection_choose_title), eyebrow = current.preview.clinicName,
                    body = stringResource(R.string.clinic_connection_choose_body, current.preview.clinicName))
                ClinicTypePicker(current.types, current.preview.request?.types.orEmpty().toSet()) { viewModel.choose(it, current.sendAt) }
                ClinicDeliveryRows(current.sendAt, current.preview.endpointHost) { viewModel.choose(current.types, it) }
                PrimaryButton(stringResource(R.string.clinic_connection_done), onClick = { choosing = false },
                    modifier = Modifier.padding(top = GeistSpacing.space8).testTag("clinic.primary"))
            } else key(current.preview.policy) { Review(current, onChoose = { choosing = true }, onChange = { viewModel.choose(it, current.sendAt) },
                onAgree = viewModel::agree, onNotNow = onDone) }
            is ClinicJoinState.RequestUnavailable -> ClinicStatusPage("clinic.join.requestUnavailable", ClinicIcon.OFFLINE, ClinicTone.WARN,
                stringResource(R.string.clinic_connection_request_unavailable_title, current.clinicName),
                stringResource(R.string.clinic_connection_request_unavailable_body),
                primary = stringResource(R.string.clinic_connection_try_again) to viewModel::load,
                secondary = stringResource(R.string.clinic_connection_not_now) to onDone)
            is ClinicJoinState.Permission -> ClinicPage("clinic.join.permission") {
                ClinicHeadline(stringResource(R.string.clinic_connection_permission_title),
                    body = stringResource(R.string.clinic_connection_permission_body))
                val labs = ClinicDataCatalog.LAB_RESULTS in current.types
                val groups = (current.types - ClinicDataCatalog.LAB_RESULTS).groupingBy { ClinicDataCatalog.metrics.getValue(it).category }.eachCount()
                ClinicGroup(null, stringResource(R.string.clinic_connection_permission_footer), groups.map<_, _, @Composable (Shape) -> Unit> { (category, count) ->
                    { shape -> ClinicValueRow(shape, category.localizedDisplayName(),
                        pluralStringResource(R.plurals.clinic_connection_types_count, count, count),
                        "clinic.permission.${category.name.lowercase()}") }
                } + if (labs) listOf<@Composable (Shape) -> Unit>({ shape -> ClinicValueRow(shape, clinicTypeName(ClinicDataCatalog.LAB_RESULTS),
                    pluralStringResource(R.plurals.clinic_connection_types_count, 1, 1), "clinic.permission.labs") }) else emptyList())
                PrimaryButton(stringResource(R.string.clinic_connection_permission_continue),
                    onClick = { askPermissions(viewModel.requestedPermissions()) },
                    modifier = Modifier.padding(top = GeistSpacing.space8).testTag("clinic.primary"))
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

/** Types listed by name on the review; the rest are one tap away in the picker. */
private const val LISTED_TYPES = 8

@Composable
private fun Review(state: ClinicJoinState.Review, onChoose: () -> Unit, onChange: (Set<String>) -> Unit, onAgree: () -> Unit,
    onNotNow: () -> Unit) {
    val preview = state.preview
    val policy = requireNotNull(preview.policy)
    val requested = preview.request?.types.orEmpty()
    val asked = ClinicDataCatalog.available(requested)
    val private = asked.filter(ClinicDataCatalog::isPrivate)
    val name = preview.clinicName
    val colors = LocalGeistColors.current
    ClinicPage("clinic.join.review") {
        ClinicHeadline(stringResource(R.string.clinic_connection_review_title, name), eyebrow = name,
            body = stringResource(R.string.clinic_connection_review_body, name))
        if (state.changed) {
            ClinicBanner(stringResource(R.string.clinic_connection_policy_changed, name), ClinicTone.WARN,
                Modifier.testTag("clinic.review.changed"))
        }
        val unavailable = requested.size - asked.size
        ClinicGroup(stringResource(R.string.clinic_connection_access_what_sent),
            if (unavailable > 0) pluralStringResource(R.plurals.clinic_connection_unavailable, unavailable, unavailable) else null,
            (ClinicDataCatalog.ids.filter { it in state.types && it !in private }.take(LISTED_TYPES)
                .map<String, @Composable (Shape) -> Unit> { type -> { shape ->
                    ClinicValueRow(shape, clinicTypeName(type), null, "clinic.review.type.$type")
                } }) + { shape ->
                    ToolRow(shape, stringResource(R.string.clinic_connection_choose_title), subtitle = clinicTypesSummary(state.types),
                        onClick = onChoose, enabled = !state.joining, modifier = Modifier.testTag("clinic.review.choose"))
                })
        if (private.isNotEmpty()) ClinicGroup(stringResource(R.string.clinic_connection_more_private),
            stringResource(R.string.clinic_connection_private_footer), private.map { type ->
                { shape -> ClinicTypeSwitch(shape, type, state.types, stringResource(R.string.clinic_connection_asked_for), onChange) }
            })
        // The clinic's server learns the choices; named when it is not where the data goes.
        val choicesHost = policy.api?.let(::endpointHost)?.takeIf { it != preview.endpointHost }
        ClinicGroup(null, stringResource(R.string.clinic_connection_review_learns, name), listOfNotNull(
            { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_when),
                stringResource(R.string.clinic_connection_when_value, localTime(state.sendAt)), "clinic.row.when") },
            { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_sent_to),
                preview.endpointHost ?: stringResource(R.string.clinic_connection_review_host_unknown, name),
                "clinic.row.sentTo", mono = preview.endpointHost != null) },
            { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_cost),
                stringResource(R.string.clinic_connection_cost_value, name), "clinic.row.cost") },
            choicesHost?.let { { shape: Shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_choices_to), it,
                "clinic.row.choicesTo", mono = true) } },
        ))
        Text(stringResource(R.string.clinic_connection_review_consent, name), style = GeistType.copy14,
            color = colors.secondary, modifier = Modifier.padding(top = GeistSpacing.space6, start = GeistSpacing.space4,
                end = GeistSpacing.space4).testTag("clinic.consent"))
        PrimaryButton(stringResource(R.string.clinic_connection_review_agree), onClick = onAgree, isLoading = state.joining,
            enabled = state.types.isNotEmpty(),
            modifier = Modifier.padding(top = GeistSpacing.space6).testTag("clinic.primary"))
        Box(Modifier.fillMaxWidth().padding(top = GeistSpacing.space2), contentAlignment = Alignment.Center) {
            androidx.compose.material3.TextButton(onClick = onNotNow, enabled = !state.joining,
                modifier = Modifier.testTag("clinic.notNow")) {
                Text(stringResource(R.string.clinic_connection_not_now), style = GeistType.button14, color = colors.brandPrimary)
            }
        }
    }
}
