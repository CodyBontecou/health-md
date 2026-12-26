package com.healthmd.presentation.clinic

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import com.healthmd.presentation.common.SecondaryButton
import com.healthmd.presentation.common.SubScreen
import com.healthmd.presentation.diagnostics.ToolSwitchRow
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors

/**
 * The managed clinic export (design: managed_locked, managed_editable). Locked when the policy says
 * `patientMayChange: false`; otherwise the patient may turn types off and move the time. The
 * endpoint and the format never change here, and no type can be added.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ClinicManagedScreen(onBack: () -> Unit, viewModel: ClinicAccessViewModel = hiltViewModel()) {
    val status by viewModel.status.collectAsStateWithLifecycle()
    val busy by viewModel.busy.collectAsStateWithLifecycle()
    val colors = LocalGeistColors.current
    val policy = status.policy
    val name = status.clinicName ?: stringResource(R.string.m3_tools_clinic_fallback_name)
    var showTypes by remember { mutableStateOf(false) }
    var pickTime by remember { mutableStateOf(false) }
    SubScreen(
        title = name,
        onBack = onBack,
        modifier = Modifier.background(colors.background100).statusBarsPadding().navigationBarsPadding().clinicTestTags(),
    ) {
        if (policy == null || !status.active) {
            ClinicPage("clinic.managed.none") {
                ClinicBanner(stringResource(R.string.clinic_connection_access_policy_missing, name), ClinicTone.PLAIN)
            }
            return@SubScreen
        }
        val sendAt = status.effectiveSendAt.orEmpty()
        val host = endpointHost(status.endpoint)
        if (!policy.patientMayChange) {
            ClinicPage("clinic.managed.locked") {
                ClinicHeadline(stringResource(R.string.clinic_connection_managed_title, name),
                    eyebrow = stringResource(R.string.clinic_connection_managed_locked_eyebrow, name))
                ClinicBanner(stringResource(R.string.clinic_connection_managed_locked_banner, name), ClinicTone.PLAIN)
                ClinicGroup(stringResource(R.string.clinic_connection_managed_set_by, name),
                    stringResource(R.string.clinic_connection_managed_own_exports), listOf(
                        { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_sent_to), host, "clinic.row.sentTo", locked = true, mono = true) },
                        { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_data),
                            pluralStringResource(R.plurals.clinic_connection_types_count, policy.data.size, policy.data.size), "clinic.row.data", locked = true) },
                        { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_when),
                            stringResource(R.string.clinic_connection_when_value, localTime(sendAt)), "clinic.row.when", locked = true) },
                        { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_format), "JSON", "clinic.row.format", locked = true) },
                    ))
                if (showTypes) {
                    ClinicGroup(stringResource(R.string.clinic_connection_access_what_sent), rows = policy.data.map { type ->
                        { shape -> ClinicValueRow(shape, stringResource(type.label()), null, "clinic.type.${type.wireValue}", locked = true) }
                    })
                } else {
                    SecondaryButton(stringResource(R.string.clinic_connection_managed_see_what), onClick = { showTypes = true },
                        modifier = Modifier.fillMaxWidth().padding(top = GeistSpacing.space6).testTag("clinic.secondary"))
                }
            }
        } else {
            val enabledTypes = status.effectiveTypes
            ClinicPage("clinic.managed.editable") {
                ClinicHeadline(stringResource(R.string.clinic_connection_managed_title, name),
                    eyebrow = stringResource(R.string.clinic_connection_managed_editable_eyebrow, name))
                ClinicBanner(stringResource(R.string.clinic_connection_managed_editable_banner, name), ClinicTone.INFO)
                ClinicGroup(stringResource(R.string.clinic_connection_row_data),
                    stringResource(R.string.clinic_connection_managed_data_footer, name), policy.data.map { type ->
                        { shape ->
                            val on = type in enabledTypes
                            // The last type cannot be turned off: turning sharing off is the way to stop.
                            ToolSwitchRow(shape, stringResource(type.label()), on, enabled = !busy && !(on && enabledTypes.size == 1),
                                tag = "clinic.type.${type.wireValue}", onCheckedChange = { viewModel.setTypeEnabled(type, it) })
                        }
                    })
                ClinicGroup(stringResource(R.string.clinic_connection_managed_delivery), rows = listOf(
                    { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_when), localTime(sendAt),
                        "clinic.row.when", onClick = { pickTime = true }) },
                    { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_row_sent_to), host, "clinic.row.sentTo", locked = true, mono = true) },
                ))
            }
            if (pickTime) {
                val picker = rememberTimePickerState(initialHour = sendAt.take(2).toIntOrNull() ?: 7,
                    initialMinute = sendAt.takeLast(2).toIntOrNull() ?: 0)
                AlertDialog(
                    onDismissRequest = { pickTime = false },
                    confirmButton = {
                        TextButton(onClick = { pickTime = false; viewModel.setSendAt(picker.hour, picker.minute) },
                            modifier = Modifier.testTag("clinic.time.save")) {
                            Text(stringResource(R.string.clinic_connection_done), style = GeistType.button14, color = colors.brandPrimary)
                        }
                    },
                    text = { TimePicker(picker) },
                )
            }
        }
    }
}
