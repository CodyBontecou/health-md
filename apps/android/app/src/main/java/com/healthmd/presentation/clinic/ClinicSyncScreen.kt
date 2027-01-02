package com.healthmd.presentation.clinic

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import com.healthmd.data.clinicsync.ClinicSyncExportResult
import com.healthmd.data.clinicsync.ClinicSyncProgress
import com.healthmd.presentation.common.SubScreen
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** A refresh the patient started by tapping a request (design: sync_sending, sync_sent, sync_failed). */
@Composable
fun ClinicSyncScreen(onDone: () -> Unit, viewModel: ClinicAccessViewModel = hiltViewModel()) {
    val progress by viewModel.syncProgress.collectAsStateWithLifecycle()
    val status by viewModel.status.collectAsStateWithLifecycle()
    val colors = LocalGeistColors.current
    val name = status.clinicName ?: stringResource(R.string.m3_tools_clinic_fallback_name)
    val done = { viewModel.clearSyncProgress(); onDone() }
    SubScreen(
        title = stringResource(R.string.m3_tools_clinic_title),
        onBack = if (progress is ClinicSyncProgress.Sending) null else done,
        modifier = Modifier.background(colors.background100).statusBarsPadding().navigationBarsPadding().clinicTestTags(),
    ) {
        when (val current = progress) {
            ClinicSyncProgress.Idle, ClinicSyncProgress.Sending -> Column(
                Modifier.fillMaxSize().padding(GeistSpacing.space4).testTag("clinic.sync.sending"),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
            ) {
                Text(name, style = GeistType.label14, color = colors.brandPrimary)
                Text(stringResource(R.string.clinic_connection_sync_sending_title), style = GeistType.heading24, color = colors.primary,
                    modifier = Modifier.padding(top = GeistSpacing.space2))
                CircularProgressIndicator(color = colors.brandPrimary, modifier = Modifier.padding(top = GeistSpacing.space8))
                Text(stringResource(R.string.clinic_connection_sync_sending_body), style = GeistType.copy14, color = colors.secondary,
                    modifier = Modifier.padding(top = GeistSpacing.space4))
            }
            is ClinicSyncProgress.Sent -> {
                val time = Instant.ofEpochMilli(current.atMilliseconds).atZone(ZoneId.systemDefault()).toLocalTime()
                    .format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
                ClinicStatusPage("clinic.sync.sent", ClinicIcon.CHECK, ClinicTone.GOOD,
                    stringResource(R.string.clinic_connection_sync_sent_title, name),
                    primary = stringResource(R.string.clinic_connection_done) to done) {
                    ClinicGroup(null, rows = listOf(
                        { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_sync_sent), time, "clinic.row.sent") },
                        { shape -> ClinicValueRow(shape, stringResource(R.string.clinic_connection_sync_covers),
                            stringResource(R.string.clinic_connection_sync_covers_value), "clinic.row.covers") },
                    ))
                }
            }
            is ClinicSyncProgress.Failed -> ClinicStatusPage("clinic.sync.failed", ClinicIcon.OFFLINE, ClinicTone.WARN,
                stringResource(when (current.result) {
                    ClinicSyncExportResult.SENT_WITHOUT_LABS -> R.string.clinic_connection_labs_not_sent
                    ClinicSyncExportResult.NO_LAB_RESULTS -> R.string.clinic_connection_notify_labs_none_title
                    else -> R.string.clinic_connection_sync_failed_title
                }),
                when (current.result) {
                    ClinicSyncExportResult.SENT_WITHOUT_LABS -> stringResource(R.string.clinic_connection_sync_labs_not_sent_body, name)
                    ClinicSyncExportResult.NO_LAB_RESULTS -> stringResource(R.string.clinic_connection_labs_guidance)
                    else -> stringResource(R.string.clinic_connection_sync_failed_body, name)
                },
                primary = stringResource(R.string.clinic_connection_try_again) to viewModel::retrySync,
                secondary = stringResource(R.string.clinic_connection_done) to done)
        }
    }
}
