package com.healthmd.presentation.settings

import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.ArrowOutward
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.style.TextAlign
import com.healthmd.R
import com.healthmd.presentation.theme.GeistAdaptiveLayout
import com.healthmd.presentation.theme.GeistRadii
import com.healthmd.presentation.theme.GeistSizes
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors

/**
 * A Settings list group, iOS style (DESIGN.md `list-group`): a small section label, then one
 * card of rows: 26dp outer corners, square inner corners, and a 1dp hairline of the page color
 * between rows.
 */
@Composable
internal fun SettingsGroup(
    title: String,
    rows: List<@Composable (Shape) -> Unit>,
    modifier: Modifier = Modifier,
) {
    val colors = LocalGeistColors.current
    Column(modifier.fillMaxWidth()) {
        Text(
            text = title,
            style = GeistType.button12,
            color = colors.secondary,
            modifier = Modifier
                .padding(start = GeistSpacing.space4, top = GeistSpacing.space6, bottom = GeistSpacing.space2)
                .semantics { heading() },
        )
        Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
            rows.forEachIndexed { index, row -> row(groupRowShape(index, rows.size)) }
        }
    }
}

/** The card's 26dp outer corners on the group's first and last rows, square between rows. */
internal fun groupRowShape(index: Int, count: Int): Shape {
    val outer = GeistRadii.large
    val inner = 0.dp
    val top = if (index == 0) outer else inner
    val bottom = if (index == count - 1) outer else inner
    return RoundedCornerShape(topStart = top, topEnd = top, bottomStart = bottom, bottomEnd = bottom)
}

/** Trailing status tone: positive states read in the success color, others in secondary text. */
internal enum class SettingsTrailingTone { NEUTRAL, POSITIVE }

/** A destination's state, drawn as a capsule badge: ready, needs attention, or off. */
internal enum class SettingsBadgeTone { OK, ATTENTION, OFF }

internal data class SettingsBadge(val title: String, val tone: SettingsBadgeTone)

/** The capsule status badge beside a destination row's chevron. */
@Composable
internal fun SettingsBadgePill(badge: SettingsBadge, modifier: Modifier = Modifier) {
    val colors = LocalGeistColors.current
    Text(
        badge.title,
        style = GeistType.label12,
        color = when (badge.tone) {
            SettingsBadgeTone.OK -> colors.success
            SettingsBadgeTone.ATTENTION -> colors.error
            SettingsBadgeTone.OFF -> colors.secondary
        },
        modifier = modifier
            .clip(RoundedCornerShape(GeistRadii.full))
            .background(colors.gray.c300)
            .padding(horizontal = GeistSpacing.space2, vertical = 2.dp),
    )
}

/**
 * One Settings row: a 40dp icon circle, title and optional subtitle, a trailing status value,
 * and a chevron (or an outward arrow for external links). The whole row is one action.
 */
@Composable
internal fun SettingsRow(
    shape: Shape,
    title: String,
    icon: ImageVector?,
    onClick: (() -> Unit)?,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    trailing: String? = null,
    trailingTone: SettingsTrailingTone = SettingsTrailingTone.NEUTRAL,
    external: Boolean = false,
    selected: Boolean = false,
    trailingContent: (@Composable () -> Unit)? = null,
    below: (@Composable ColumnScope.() -> Unit)? = null,
    badge: SettingsBadge? = null,
    enabled: Boolean = true,
) {
    val colors = LocalGeistColors.current
    val container = if (selected) colors.secondaryContainer else colors.background200
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(container)
            .then(if (onClick != null) Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick) else Modifier)
            // Only the entry open beside the list reports selection; phones have none.
            .then(if (selected) Modifier.semantics { this.selected = true } else Modifier)
            // iOS row heights: 48dp, 58dp with a subtitle (GlassMetrics.rowMinHeight).
            .heightIn(min = if (subtitle != null) 58.dp else GeistSizes.minimumTouchTarget)
            .padding(start = GeistSpacing.space4, end = GeistSpacing.space3, top = GeistSpacing.space2, bottom = GeistSpacing.space2),
        verticalArrangement = Arrangement.Center,
    ) {
        androidx.compose.foundation.layout.BoxWithConstraints(Modifier.fillMaxWidth()) {
            // Constrained panes give labels and values separate lines at the user’s text scale.
            val reading = GeistAdaptiveLayout.stackDetailedControls(maxWidth.value, LocalDensity.current.fontScale)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space3),
            ) {
                if (!reading && icon != null) {
                    // iOS icon tile: a 30dp rounded square in the accent tint.
                    Box(
                        Modifier
                            .size(30.dp)
                            .background(
                                if (selected) colors.brandPrimary else colors.secondaryContainer,
                                RoundedCornerShape(GeistRadii.small),
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            icon,
                            contentDescription = null,
                            tint = if (selected) colors.brandOnPrimary else colors.brandPrimary,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        title,
                        style = GeistType.label16,
                        color = when {
                            !enabled -> colors.disabled
                            selected -> colors.onSecondaryContainer
                            else -> colors.primary
                        },
                    )
                    subtitle?.let {
                        Text(it, style = GeistType.copy13, color = if (selected) colors.onSecondaryContainer else colors.secondary)
                    }
                    if (reading && trailing != null) {
                        Text(
                            trailing,
                            style = GeistType.label14,
                            color = if (trailingTone == SettingsTrailingTone.POSITIVE) colors.success else colors.secondary,
                            modifier = Modifier.padding(top = GeistSpacing.space1),
                        )
                    }
                }
                badge?.let { SettingsBadgePill(it) }
                trailing?.takeUnless { reading }?.let {
                    Text(
                        it,
                        style = GeistType.label14,
                        color = if (trailingTone == SettingsTrailingTone.POSITIVE) colors.success else colors.secondary,
                        textAlign = TextAlign.End,
                        // The title takes the free space so the value sits by the chevron, as on iOS.
                modifier = Modifier.widthIn(max = 200.dp),
                    )
                }
                if (trailingContent != null) {
                    trailingContent()
                } else if (onClick != null) {
                    Icon(
                        if (external) Icons.Outlined.ArrowOutward else Icons.AutoMirrored.Outlined.KeyboardArrowRight,
                        contentDescription = null,
                        tint = colors.disabled,
                        modifier = Modifier.size(if (external) 16.dp else 20.dp),
                    )
                }
            }
        }
        below?.invoke(this)
    }
}

/** The board's plan card: the app icon on the primary container, the plan, restore or manage. */
@Composable
internal fun SettingsPlanCard(
    plan: String,
    onClick: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val colors = LocalGeistColors.current
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(GeistRadii.large))
            .background(colors.brandSubtle)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(GeistSpacing.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space4),
    ) {
        Image(
            painter = painterResource(R.drawable.app_icon),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.size(56.dp).clip(RoundedCornerShape(GeistRadii.medium)),
        )
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.app_name), style = GeistType.label18.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold), color = colors.brandOnSubtle)
            Text(plan, style = GeistType.copy14, color = colors.brandOnSubtle)
        }
        if (onClick != null) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = colors.brandOnSubtle)
        }
    }
}
