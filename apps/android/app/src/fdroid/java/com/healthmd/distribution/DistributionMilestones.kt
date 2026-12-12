package com.healthmd.distribution

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import com.healthmd.R

/** F-Droid has no analytics: no Welcome line and no Settings switch. */
@Composable
fun DistributionWelcomeMilestoneConsent() = Unit

@Composable
fun DistributionMilestoneSharingSettings() = Unit

@Composable
fun distributionPrivacySummary(): String = stringResource(R.string.settings_no_analytics)
