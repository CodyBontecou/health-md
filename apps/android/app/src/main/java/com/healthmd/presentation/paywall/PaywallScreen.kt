package com.healthmd.presentation.paywall

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

import com.healthmd.R
import com.healthmd.domain.billing.BillingError
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import androidx.compose.ui.platform.LocalUriHandler
import com.healthmd.presentation.common.*
import com.healthmd.presentation.theme.AppColors
import com.healthmd.presentation.theme.GeistAdaptiveLayout
import com.healthmd.presentation.theme.Radii
import com.healthmd.presentation.theme.Spacing

/**
 * Full-screen paywall shown when user hits a premium feature gate.
 * 
 * Features:
 * - Shows live price from Google Play productDetails
 * - Purchase and restore actions, plus an optional close action for standalone use
 * - Loading states for purchase and restore operations
 * - Error message display
 * - Auto-dismiss on successful unlock (handled in navigation)
 * - Debug controls in debug builds
 */
@Composable
fun PaywallScreen(
    onPurchase: () -> Unit,
    onRestore: () -> Unit,
    onDismiss: (() -> Unit)?,
    offers: List<PurchaseOffer> = emptyList(),
    onPlanPurchase: (PurchasePlan) -> Unit = { onPurchase() },
    /** A renewing subscription is owned: say so before Lifetime is bought. */
    warnBeforeLifetime: Boolean = false,
    onRetry: () -> Unit = {},
    subtitle: String,
    isPurchasing: Boolean = false,
    isRestoring: Boolean = false,
    priceText: String? = null,
    purchaseError: BillingError? = null,
    onClearError: () -> Unit = {},
    purchasesAvailable: Boolean = true,
    fullAccessIncluded: Boolean = false,
    /** The three-slide carousel; false inside a host pager such as onboarding. */
    carousel: Boolean = true,
    /** Play's page for the owned plan (see PlaySubscriptionLinks.forStatus), else its list. */
    manageSubscriptionsUrl: String = com.healthmd.domain.billing.PlaySubscriptionLinks.SUBSCRIPTION_CENTER,
    // Debug props
    isDebugBuild: Boolean = false,
    debugUnlockOverride: Boolean? = null,
    onDebugToggleUnlock: () -> Unit = {},
    onDebugResetState: () -> Unit = {},
) {
    val isLoading = isPurchasing || isRestoring
    val uriHandler = LocalUriHandler.current
    val scrollState = rememberScrollState()
    val errorMessage = when (purchaseError) {
        BillingError.PRODUCT_UNAVAILABLE -> stringResource(R.string.billing_error_product_unavailable)
        BillingError.SERVICE_UNAVAILABLE -> stringResource(R.string.billing_error_service_unavailable)
        BillingError.PURCHASE_FAILED -> stringResource(R.string.billing_error_purchase_failed)
        BillingError.NO_PREVIOUS_PURCHASE -> stringResource(R.string.billing_error_no_previous_purchase)
        BillingError.RESTORE_FAILED -> stringResource(R.string.billing_error_restore_failed)
        null -> null
    }

    // Clear error when user starts a new action
    LaunchedEffect(isPurchasing, isRestoring) {
        if (isPurchasing || isRestoring) {
            onClearError()
        }
    }

    var pendingLifetime by remember { mutableStateOf(false) }
    val guardedPlanPurchase: (PurchasePlan) -> Unit = { plan ->
        if (plan == PurchasePlan.LIFETIME && warnBeforeLifetime) pendingLifetime = true else onPlanPurchase(plan)
    }
    if (pendingLifetime) {
        LifetimeWarningDialog(
            onConfirm = {
                pendingLifetime = false
                onPlanPurchase(PurchasePlan.LIFETIME)
            },
            onDismiss = { pendingLifetime = false },
        )
    }

    // Store channels use the carousel; included-access channels keep the single-page summary.
    if (carousel && purchasesAvailable && !fullAccessIncluded) {
        PaywallCarousel(
            offers = offers,
            onPlanPurchase = guardedPlanPurchase,
            onRestore = onRestore,
            onRetry = onRetry,
            onDismiss = onDismiss,
            isPurchasing = isPurchasing,
            isRestoring = isRestoring,
            errorMessage = errorMessage,
            manageSubscriptionsUrl = manageSubscriptionsUrl,
            debugControls = if (isDebugBuild) {
                {
                    DebugPurchaseControls(
                        debugUnlockOverride = debugUnlockOverride,
                        onToggleUnlock = onDebugToggleUnlock,
                        onResetState = onDebugResetState,
                    )
                }
            } else {
                null
            },
        )
        return
    }

    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
    val readingLayout = GeistAdaptiveLayout.readingFirst(
        maxWidth.value, maxHeight.value, LocalDensity.current.fontScale,
    )
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(AppColors.bgPrimary)
            .verticalScroll(scrollState)
            .padding(horizontal = Spacing.md, vertical = Spacing.lg),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (onDismiss != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding(),
                horizontalArrangement = Arrangement.End,
            ) {
                IconButton(
                    onClick = onDismiss,
                    enabled = !isLoading,
                ) {
                    Icon(
                        Icons.Filled.Close,
                        contentDescription = stringResource(R.string.close),
                        tint = AppColors.textMuted,
                    )
                }
            }

            Spacer(modifier = Modifier.height(Spacing.lg))
        }

        if (!readingLayout) {
            Image(
                painter = painterResource(id = R.drawable.app_icon),
                contentDescription = null,
                modifier = Modifier
                    .size(96.dp)
                    .clip(RoundedCornerShape(Radii.card))
                    .border(1.dp, AppColors.borderDefault, RoundedCornerShape(Radii.card)),
                contentScale = ContentScale.Crop,
            )
            Spacer(modifier = Modifier.height(Spacing.lg))
        }

        Text(
            text = stringResource(R.string.paywall_title),
            style = MaterialTheme.typography.headlineLarge,
            color = AppColors.textPrimary,
            textAlign = if (readingLayout) TextAlign.Start else TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(modifier = Modifier.height(Spacing.xs))

        Text(
            text = subtitle,
            style = MaterialTheme.typography.bodyLarge,
            color = AppColors.textSecondary,
            textAlign = if (readingLayout) TextAlign.Start else TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(modifier = Modifier.height(Spacing.lg))

        // Keep the type scale and all product information, but give the words more width.
        GeistCard(padding = if (readingLayout) Spacing.sm else Spacing.lg) {
            FeatureRow(Icons.Outlined.AllInclusive, stringResource(R.string.paywall_unlimited_exports), !readingLayout)
            Spacer(modifier = Modifier.height(Spacing.sm))
            FeatureRow(Icons.Outlined.Schedule, stringResource(R.string.paywall_scheduled_exports), !readingLayout)
            Spacer(modifier = Modifier.height(Spacing.sm))
            FeatureRow(Icons.Outlined.AutoAwesome, stringResource(R.string.paywall_future_features), !readingLayout)
            Spacer(modifier = Modifier.height(Spacing.sm))
            if (fullAccessIncluded) {
                FeatureRow(Icons.Outlined.CheckCircle, stringResource(R.string.fdroid_full_access_included), !readingLayout)
            } else {
                FeatureRow(Icons.Outlined.Payment, stringResource(R.string.paywall_plan_choices), !readingLayout)
            }
        }

        Spacer(modifier = Modifier.height(Spacing.md))

        // Error message
        if (errorMessage != null) {
            GeistCard(
                modifier = Modifier.padding(bottom = Spacing.sm),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Spacing.sm),
                ) {
                    Icon(
                        Icons.Outlined.Warning,
                        contentDescription = null,
                        tint = AppColors.error,
                        modifier = Modifier.size(20.dp),
                    )
                    Text(
                        text = errorMessage,
                        style = MaterialTheme.typography.bodySmall,
                        color = AppColors.error,
                    )
                }
            }
        }

        if (purchasesAvailable) {
            // Only display offers and trial eligibility supplied by Google Play.
            offers.forEach { offer ->
                val period = when (offer.plan) {
                    PurchasePlan.WEEKLY -> stringResource(R.string.paywall_weekly_price, offer.localizedPriceText)
                    PurchasePlan.YEARLY -> stringResource(R.string.paywall_yearly_price, offer.localizedPriceText)
                    PurchasePlan.LIFETIME -> stringResource(R.string.paywall_lifetime_price, offer.localizedPriceText)
                }
                val label = if (offer.hasSevenDayTrial) stringResource(R.string.paywall_trial_then, period) else period
                PrimaryButton(
                    text = label,
                    onClick = { onPlanPurchase(offer.plan) },
                    isLoading = isPurchasing,
                    enabled = !isLoading,
                )
                Spacer(modifier = Modifier.height(Spacing.sm))
            }
            if (offers.isEmpty()) {
                Text(stringResource(R.string.billing_error_product_unavailable), color = AppColors.textSecondary)
                TextButton(onClick = onRetry, enabled = !isLoading) {
                    Text(stringResource(R.string.paywall_retry))
                }
            }
            Text(
                stringResource(R.string.paywall_subscription_disclosure),
                style = MaterialTheme.typography.bodySmall,
                color = AppColors.textSecondary,
            )
            TextButton(onClick = { uriHandler.openUri(manageSubscriptionsUrl) }) {
                Text(stringResource(R.string.paywall_manage_subscriptions))
            }
            Row {
                TextButton(onClick = { uriHandler.openUri("https://healthmd.app/terms-of-service.html") }) {
                    Text(stringResource(R.string.paywall_terms))
                }
                TextButton(onClick = { uriHandler.openUri("https://healthmd.app/privacy-policy.html") }) {
                    Text(stringResource(R.string.paywall_privacy))
                }
            }

            Spacer(modifier = Modifier.height(Spacing.sm))

            if (isRestoring) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Spacing.xs),
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(16.dp),
                        color = AppColors.accent,
                        strokeWidth = 2.dp,
                    )
                    Text(
                        text = stringResource(R.string.paywall_restoring),
                        color = AppColors.accent,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            } else {
                TextButton(
                    onClick = onRestore,
                    enabled = !isLoading,
                ) {
                    Text(
                        text = stringResource(R.string.paywall_restore),
                        color = if (isLoading) AppColors.textMuted else AppColors.accent,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }
        }

        // Debug controls exist only for a real purchase channel.
        if (isDebugBuild && purchasesAvailable) {
            Spacer(modifier = Modifier.height(Spacing.lg))
            DebugPurchaseControls(
                debugUnlockOverride = debugUnlockOverride,
                onToggleUnlock = onDebugToggleUnlock,
                onResetState = onDebugResetState,
            )
        }

        Spacer(modifier = Modifier.height(Spacing.md))
    }
    }
}

@Composable
private fun FeatureRow(icon: ImageVector, text: String, showIcon: Boolean) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (showIcon) {
            Icon(
                icon,
                contentDescription = null,
                tint = AppColors.accent,
                modifier = Modifier.size(24.dp),
            )
            Spacer(modifier = Modifier.width(Spacing.sm))
        }
        Text(
            text = text,
            style = MaterialTheme.typography.bodyLarge,
            color = AppColors.textPrimary,
        )
    }
}

/**
 * Debug controls for testing purchase states.
 * Only shown in debug builds.
 */
@Composable
private fun DebugPurchaseControls(
    debugUnlockOverride: Boolean?,
    onToggleUnlock: () -> Unit,
    onResetState: () -> Unit,
) {
    GeistCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Outlined.BugReport,
                contentDescription = null,
                tint = AppColors.warning,
                modifier = Modifier.size(20.dp),
            )
            Spacer(modifier = Modifier.width(Spacing.sm))
            Text(
                text = stringResource(R.string.debug_purchase_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = AppColors.warning,
            )
        }
        
        Spacer(modifier = Modifier.height(Spacing.sm))
        HorizontalDivider(color = AppColors.borderDefault)
        Spacer(modifier = Modifier.height(Spacing.sm))

        // Current debug state
        val stateText = when (debugUnlockOverride) {
            true -> stringResource(R.string.debug_state_unlocked)
            false -> stringResource(R.string.debug_state_locked)
            null -> stringResource(R.string.debug_state_normal)
        }
        Text(
            text = stringResource(R.string.debug_current_state, stateText),
            style = MaterialTheme.typography.bodySmall,
            color = AppColors.textSecondary,
        )

        Spacer(modifier = Modifier.height(Spacing.sm))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(Spacing.sm),
        ) {
            SecondaryButton(
                text = stringResource(R.string.debug_toggle_unlock),
                onClick = onToggleUnlock,
                modifier = Modifier.weight(1f),
            )
            SecondaryButton(
                text = stringResource(R.string.debug_reset_state),
                onClick = onResetState,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

/** Shown before Lifetime is bought while a subscription still renews (paywall and onboarding). */
@Composable
fun LifetimeWarningDialog(onConfirm: () -> Unit, onDismiss: () -> Unit) {
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.lifetime_warning_title)) },
        text = { Text(stringResource(R.string.lifetime_warning_body)) },
        confirmButton = {
            androidx.compose.material3.TextButton(onClick = onConfirm) {
                Text(stringResource(R.string.lifetime_warning_continue))
            }
        },
        dismissButton = {
            androidx.compose.material3.TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.lifetime_notice_dismiss))
            }
        },
    )
}
