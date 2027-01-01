package com.healthmd.presentation.clinic

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TriStateCheckbox
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.state.ToggleableState
import androidx.health.connect.client.PermissionController
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import com.healthmd.domain.billing.ClinicDataCatalog
import com.healthmd.domain.billing.ClinicDataChoice
import com.healthmd.domain.billing.ClinicPendingRequest
import com.healthmd.domain.model.HealthMetricCategory
import com.healthmd.presentation.common.PrimaryButton
import com.healthmd.presentation.common.SecondaryButton
import com.healthmd.presentation.common.SubScreen
import com.healthmd.presentation.diagnostics.ToolFieldRow
import com.healthmd.presentation.diagnostics.ToolRow
import com.healthmd.presentation.diagnostics.ToolRows
import com.healthmd.presentation.diagnostics.ToolSwitchRow
import com.healthmd.presentation.i18n.localizedDisplayName
import com.healthmd.presentation.theme.GeistRadii
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors
import com.healthmd.testing.TestMode

/** Asks Health Connect for what the patient chose. Test mode never touches Health Connect. */
@Composable
internal fun rememberClinicPermissionRequest(onHandled: () -> Unit): (Set<String>) -> Unit {
    val launcher = rememberLauncherForActivityResult(
        remember { PermissionController.createRequestPermissionResultContract() }) { onHandled() }
    return { permissions ->
        if (permissions.isEmpty() || TestMode.isActive) onHandled()
        else runCatching { launcher.launch(permissions) }.onFailure { onHandled() }
    }
}

/** A contract type's name in the app's language. */
@Composable
internal fun clinicTypeName(type: String): String = if (type == ClinicDataCatalog.LAB_RESULTS)
    stringResource(R.string.clinic_connection_lab_results) else ClinicDataCatalog.metrics[type]?.localizedDisplayName() ?: type

/** "15 types: Sleep, Heart, Activity and 2 more": groups of a selection, never clinic-supplied text. */
@Composable
internal fun clinicTypesSummary(types: Collection<String>): String {
    if (types.isEmpty()) return stringResource(R.string.clinic_connection_nothing_on)
    val used = types.filter { it != ClinicDataCatalog.LAB_RESULTS }.mapNotNull { ClinicDataCatalog.metrics[it]?.category }.toSet()
    val names = ClinicDataCatalog.categories.filter { it in used }.map { it.localizedDisplayName() } +
        if (ClinicDataCatalog.LAB_RESULTS in types) listOf(clinicTypeName(ClinicDataCatalog.LAB_RESULTS)) else emptyList()
    val groups = names.take(SUMMARY_GROUPS).joinToString(", ")
    val text = if (names.size > SUMMARY_GROUPS)
        stringResource(R.string.clinic_connection_groups_more, groups, names.size - SUMMARY_GROUPS) else groups
    return pluralStringResource(R.plurals.clinic_connection_types_summary, types.size, types.size, text)
}

private const val SUMMARY_GROUPS = 4

@Composable
internal fun ClinicTypeSwitch(shape: Shape, type: String, types: Set<String>, note: String?, onChange: (Set<String>) -> Unit) {
    ToolSwitchRow(shape, clinicTypeName(type), type in types, enabled = true, subtitle = note, tag = "clinic.type.$type",
        onCheckedChange = { on -> onChange(if (on) types + type else types - type) })
}

/**
 * Every type this phone can send, by group. Requested types say "Asked for"; private groups are
 * apart and never turned on by a shortcut.
 */
@Composable
fun ClinicTypePicker(types: Set<String>, requested: Set<String>, onChange: (Set<String>) -> Unit) {
    val colors = LocalGeistColors.current
    var query by rememberSaveable { mutableStateOf("") }
    var expanded by rememberSaveable { mutableStateOf(listOf<String>()) }
    val asked = stringResource(R.string.clinic_connection_asked_for)
    val typeRow: (String) -> @Composable (Shape) -> Unit = { type ->
        { shape -> ClinicTypeSwitch(shape, type, types, asked.takeIf { type in requested }, onChange) }
    }
    Text(pluralStringResource(R.plurals.clinic_connection_types_on, types.size, types.size), style = GeistType.copy16,
        color = colors.secondary, modifier = Modifier.padding(top = GeistSpacing.space4).testTag("clinic.types.count"))
    ToolRows(listOf { shape ->
        ToolFieldRow(shape) {
            OutlinedTextField(query, { query = it }, label = { Text(stringResource(R.string.search_metrics_hint)) },
                singleLine = true, shape = RoundedCornerShape(GeistRadii.small),
                modifier = Modifier.fillMaxWidth().testTag("clinic.types.search"))
        }
    }, Modifier.padding(top = GeistSpacing.space4))
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(top = GeistSpacing.space2),
        horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space2)) {
        SuggestionChip(onClick = {
            // Private types stay as they are: a shortcut never turns one on.
            onChange(ClinicDataCatalog.available(requested).filterTo(mutableSetOf()) { !ClinicDataCatalog.isPrivate(it) || it in types })
        }, label = { Text(stringResource(R.string.clinic_connection_only_asked)) }, modifier = Modifier.testTag("clinic.types.onlyAsked"))
        SuggestionChip(onClick = { onChange(types + ClinicDataCatalog.ids.filterNot(ClinicDataCatalog::isPrivate)) },
            label = { Text(stringResource(R.string.clinic_connection_everything)) }, modifier = Modifier.testTag("clinic.types.everything"))
        SuggestionChip(onClick = { onChange(emptySet()) }, label = { Text(stringResource(R.string.clinic_connection_select_none)) },
            modifier = Modifier.testTag("clinic.types.none"))
    }
    val search = query.trim()
    if (search.isNotEmpty()) {
        val found = ClinicDataCatalog.ids.filter { clinicTypeName(it).contains(search, ignoreCase = true) }
        if (found.isEmpty()) Text(stringResource(R.string.clinic_connection_no_match), style = GeistType.copy14, color = colors.secondary,
            modifier = Modifier.padding(GeistSpacing.space4))
        else ClinicGroup(null, rows = found.map(typeRow))
        return
    }
    val groups: @Composable (List<HealthMetricCategory>) -> Unit = { categories ->
        ToolRows(categories.flatMap { category ->
            val ids = ClinicDataCatalog.inCategory(category)
            val open = category.name in expanded
            listOf<@Composable (Shape) -> Unit> { shape ->
                GroupRow(shape, category, ids, types, open, onChange) {
                    expanded = if (open) expanded - category.name else expanded + category.name
                }
            } + if (open) ids.map(typeRow) else emptyList()
        })
    }
    Box(Modifier.padding(top = GeistSpacing.space4))
    groups(ClinicDataCatalog.categories.filterNot { it in ClinicDataCatalog.privateCategories })
    ClinicGroup(stringResource(R.string.clinic_connection_more_private), rows = emptyList())
    groups(ClinicDataCatalog.categories.filter { it in ClinicDataCatalog.privateCategories })
    ToolRows(listOf(typeRow(ClinicDataCatalog.LAB_RESULTS)))
}

@Composable
private fun GroupRow(shape: Shape, category: HealthMetricCategory, ids: List<String>, types: Set<String>, open: Boolean,
    onChange: (Set<String>) -> Unit, onExpand: () -> Unit) {
    val name = category.localizedDisplayName()
    val on = ids.count { it in types }
    ToolRow(shape, name, subtitle = stringResource(R.string.clinic_connection_group_count, on, ids.size), onClick = onExpand,
        modifier = Modifier.testTag("clinic.types.group.${category.name.lowercase()}"), showChevron = false) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TriStateCheckbox(
                state = if (on == ids.size) ToggleableState.On else if (on > 0) ToggleableState.Indeterminate else ToggleableState.Off,
                onClick = { onChange(if (on == ids.size) types - ids.toSet() else types + ids) },
                modifier = Modifier.semantics { contentDescription = name }
                    .testTag("clinic.types.groupToggle.${category.name.lowercase()}"))
            Icon(if (open) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore, contentDescription = null,
                tint = LocalGeistColors.current.secondary)
        }
    }
}

/** The daily time and where the data goes. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ClinicDeliveryRows(sendAt: String, host: String?, onTime: (String) -> Unit) {
    var pickTime by remember { mutableStateOf(false) }
    ClinicGroup(stringResource(R.string.clinic_connection_managed_delivery), rows = listOfNotNull(
        { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_when), localTime(sendAt),
            "clinic.row.when", onClick = { pickTime = true }) },
        host?.let { { shape: Shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_sent_to), it,
            "clinic.row.sentTo", locked = true, mono = true) } },
    ))
    if (pickTime) {
        val picker = rememberTimePickerState(initialHour = sendAt.take(2).toIntOrNull() ?: 7,
            initialMinute = sendAt.takeLast(2).toIntOrNull() ?: 0)
        AlertDialog(
            onDismissRequest = { pickTime = false },
            confirmButton = {
                TextButton(onClick = { pickTime = false; onTime("%02d:%02d".format(java.util.Locale.ROOT, picker.hour, picker.minute)) },
                    modifier = Modifier.testTag("clinic.time.save")) {
                    Text(stringResource(R.string.clinic_connection_done), style = GeistType.button14, color = LocalGeistColors.current.brandPrimary)
                }
            },
            text = { TimePicker(picker) },
        )
    }
}

/**
 * Change what is sent to the clinic, any time. Every switch applies at once, from the next send.
 * The endpoint and the format never change here.
 */
@Composable
fun ClinicChoicesScreen(onBack: () -> Unit, viewModel: ClinicAccessViewModel = hiltViewModel()) {
    val status by viewModel.status.collectAsStateWithLifecycle()
    val name = status.clinicName ?: stringResource(R.string.m3_tools_clinic_fallback_name)
    // Types turned on here are asked for once, on the way out.
    val ask = rememberClinicPermissionRequest(onBack)
    val leave = { viewModel.missingPermissions(ask) }
    BackHandler(onBack = leave)
    SubScreen(
        title = name,
        onBack = leave,
        modifier = Modifier.background(LocalGeistColors.current.background100).statusBarsPadding().navigationBarsPadding().imePadding().clinicTestTags(),
    ) {
        if (status.policy == null || !status.active) {
            ClinicPage("clinic.choices.none") {
                ClinicBanner(stringResource(R.string.clinic_connection_access_policy_missing, name), ClinicTone.PLAIN)
            }
            return@SubScreen
        }
        val types = status.choice?.types.orEmpty().toSet()
        val sendAt = status.choice?.sendAt ?: status.request?.sendAt ?: ClinicDataChoice.DEFAULT_TIME
        ClinicPage("clinic.choices") {
            ClinicHeadline(stringResource(R.string.clinic_connection_choose_title), eyebrow = name,
                body = stringResource(R.string.clinic_connection_choices_body, name))
            if (types.isEmpty()) ClinicBanner(stringResource(R.string.clinic_connection_nothing_sent, name), ClinicTone.WARN)
            ClinicTypePicker(types, status.request?.types.orEmpty().toSet()) { viewModel.choose(it, sendAt) }
            ClinicDeliveryRows(sendAt, endpointHost(status.endpoint)) { viewModel.choose(types, it) }
        }
    }
}

/** The clinic asks for more, or for another time. Nothing changes until the patient decides. */
@Composable
internal fun ClinicRequestPage(name: String, pending: ClinicPendingRequest, choice: ClinicDataChoice?,
    onDecide: (Set<String>, String) -> Unit, onLater: () -> Unit) {
    val ordinary = pending.newTypes.filterNot(ClinicDataCatalog::isPrivate)
    val private = pending.newTypes.filter(ClinicDataCatalog::isPrivate)
    var accepted by remember(pending) { mutableStateOf(ordinary.toSet()) }
    var acceptsTime by remember(pending) { mutableStateOf(true) }
    val sending = choice?.types.orEmpty()
    ClinicPage("clinic.request") {
        ClinicHeadline(
            if (pending.newTypes.isEmpty()) stringResource(R.string.clinic_connection_request_time_title, name)
            else pluralStringResource(R.plurals.clinic_connection_request_title, pending.newTypes.size, name, pending.newTypes.size),
            eyebrow = name, body = stringResource(R.string.clinic_connection_request_body))
        val rows: (List<String>) -> List<@Composable (Shape) -> Unit> = { list ->
            list.map { type -> { shape ->
                ClinicTypeSwitch(shape, type, accepted, ClinicDataCatalog.metrics[type]?.category
                    ?.takeIf { type != ClinicDataCatalog.LAB_RESULTS }?.localizedDisplayName()) { accepted = it }
            } }
        }
        if (ordinary.isNotEmpty()) ClinicGroup(null, rows = rows(ordinary))
        if (private.isNotEmpty()) ClinicGroup(stringResource(R.string.clinic_connection_more_private),
            stringResource(R.string.clinic_connection_private_footer), rows(private))
        pending.newTime?.let { time ->
            ClinicGroup(null, rows = listOf { shape ->
                ToolSwitchRow(shape, stringResource(R.string.clinic_connection_request_time, localTime(time)), acceptsTime, enabled = true,
                    subtitle = choice?.let { stringResource(R.string.clinic_connection_request_time_now, localTime(it.sendAt)) },
                    tag = "clinic.request.time", onCheckedChange = { acceptsTime = it })
            })
        }
        Text(pluralStringResource(R.plurals.clinic_connection_request_footer, sending.size, sending.size, name), style = GeistType.copy14,
            color = LocalGeistColors.current.secondary, modifier = Modifier.padding(GeistSpacing.space4))
        val time = pending.newTime.takeIf { acceptsTime }
        PrimaryButton(stringResource(if (accepted.isEmpty() && time == null) R.string.clinic_connection_request_keep
            else R.string.clinic_connection_request_approve),
            onClick = { onDecide(sending.toSet() + accepted, time ?: choice?.sendAt ?: pending.request.sendAt) },
            modifier = Modifier.padding(top = GeistSpacing.space4).testTag("clinic.request.approve"))
        SecondaryButton(stringResource(R.string.clinic_connection_request_later), onClick = onLater,
            modifier = Modifier.fillMaxWidth().padding(top = GeistSpacing.space3).testTag("clinic.request.later"))
    }
}
