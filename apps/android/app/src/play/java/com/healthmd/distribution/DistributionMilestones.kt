package com.healthmd.distribution

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Insights
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import com.healthmd.milestones.MilestoneConsentViewModel
import com.healthmd.milestones.WelcomeConsent
import com.healthmd.presentation.common.AppSwitch
import com.healthmd.presentation.settings.SettingsGroup
import com.healthmd.presentation.settings.SettingsRow
import com.healthmd.presentation.theme.GeistSizes
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors

/** Test tags (resource ids in debuggable builds) for QA. */
object MilestoneConsentTestTags {
    const val WELCOME_NOTICE = "milestones.welcomeNotice"
    const val WELCOME_PROMPT = "milestones.welcomePrompt"
    const val ALLOW = "milestones.allow"
    const val DECLINE = "milestones.decline"
    const val SETTINGS_SWITCH = "settings.milestones.sharing"
}

/**
 * Welcome step (Play): one muted line where counts are on, or a compact Allow / No thanks prompt
 * in opt-in regions before a decision. Nothing while the region is unknown or after "No thanks".
 */
@Composable
fun DistributionWelcomeMilestoneConsent(viewModel: MilestoneConsentViewModel = hiltViewModel()) {
    val consent by viewModel.consent.collectAsStateWithLifecycle()
    val colors = LocalGeistColors.current
    when (consent?.welcome) {
        WelcomeConsent.NOTICE -> Text(
            stringResource(R.string.milestones_welcome_notice),
            style = GeistType.copy13,
            color = colors.secondary,
            textAlign = TextAlign.Center,
            modifier = Modifier.testTag(MilestoneConsentTestTags.WELCOME_NOTICE),
        )
        WelcomeConsent.PROMPT -> Column(
            Modifier.fillMaxWidth().testTag(MilestoneConsentTestTags.WELCOME_PROMPT),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                stringResource(R.string.milestones_welcome_prompt),
                style = GeistType.copy13,
                color = colors.secondary,
                textAlign = TextAlign.Center,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space2)) {
                TextButton(
                    onClick = viewModel::decline,
                    modifier = Modifier.defaultMinSize(minHeight = GeistSizes.minimumTouchTarget)
                        .testTag(MilestoneConsentTestTags.DECLINE),
                ) { Text(stringResource(R.string.milestones_decline), style = GeistType.button14, color = colors.secondary) }
                TextButton(
                    onClick = viewModel::allow,
                    modifier = Modifier.defaultMinSize(minHeight = GeistSizes.minimumTouchTarget)
                        .testTag(MilestoneConsentTestTags.ALLOW),
                ) { Text(stringResource(R.string.milestones_allow), style = GeistType.button14, color = colors.brandPrimary) }
            }
        }
        WelcomeConsent.NONE, null -> Unit
    }
}

/** App & support (Play): Privacy › "Share anonymous setup counts". */
@Composable
fun DistributionMilestoneSharingSettings(viewModel: MilestoneConsentViewModel = hiltViewModel()) {
    val consent by viewModel.consent.collectAsStateWithLifecycle()
    val colors = LocalGeistColors.current
    val sharing = consent?.sharing == true
    SettingsGroup(
        title = stringResource(R.string.settings_privacy),
        rows = listOf<@Composable (Shape) -> Unit>({ shape ->
            SettingsRow(
                shape = shape,
                title = stringResource(R.string.milestones_settings_title),
                icon = Icons.Outlined.Insights,
                onClick = null,
                modifier = Modifier
                    .testTag(MilestoneConsentTestTags.SETTINGS_SWITCH)
                    .toggleable(
                        value = sharing,
                        enabled = consent != null,
                        role = Role.Switch,
                        onValueChange = viewModel::setSharing,
                    ),
                trailingContent = { AppSwitch(checked = sharing, onCheckedChange = null, enabled = consent != null) },
                below = {
                    Text(
                        stringResource(R.string.milestones_settings_body),
                        style = GeistType.copy13,
                        color = colors.secondary,
                        modifier = Modifier.fillMaxWidth().padding(vertical = GeistSpacing.space1),
                    )
                },
            )
        }),
    )
}

/** The Settings › Privacy summary: no analytics unless setup counts are being shared. */
@Composable
fun distributionPrivacySummary(viewModel: MilestoneConsentViewModel = hiltViewModel()): String {
    val consent by viewModel.consent.collectAsStateWithLifecycle()
    return stringResource(if (consent?.sharing == true) R.string.milestones_privacy_summary else R.string.settings_no_analytics)
}
