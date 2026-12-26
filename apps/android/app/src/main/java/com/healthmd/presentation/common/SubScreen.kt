package com.healthmd.presentation.common

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import com.healthmd.presentation.theme.GlassMetrics
import com.healthmd.presentation.theme.LocalGlassPalette
import com.healthmd.presentation.theme.glassPanelShadow
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.healthmd.R
import com.healthmd.presentation.theme.GeistSizes
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors

/**
 * The iOS navigation bar, shared by every pushed screen: a round glass Back button at the start,
 * the title centered in 17sp semibold (with an optional subtitle), and trailing actions. The
 * title stays centered on the screen, not between the buttons, and wraps to two lines before it
 * would run under them. The system back gesture and predictive back are unchanged.
 */
@Composable
fun SubScreenTopBar(
    title: String,
    onBack: (() -> Unit)?,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    backButtonModifier: Modifier = Modifier,
    actions: @Composable RowScope.() -> Unit = {},
) {
    val colors = LocalGeistColors.current
    Layout(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .padding(horizontal = GlassMetrics.screenMargin, vertical = GeistSpacing.space2),
        content = {
            Box { if (onBack != null) GlassBackButton(onClick = onBack, modifier = backButtonModifier) }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space2), content = actions)
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    title,
                    style = GeistType.heading16,
                    color = colors.primary,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.semantics { heading() },
                )
                subtitle?.let {
                    Text(
                        it,
                        style = GeistType.copy13,
                        color = colors.secondary,
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        },
    ) { measurables, constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val start = measurables[0].measure(loose)
        val end = measurables[1].measure(loose.copy(maxWidth = (loose.maxWidth - start.width).coerceAtLeast(0)))
        val gap = GeistSpacing.space2.roundToPx()
        // Equal side slots keep the title centered on the screen.
        val side = maxOf(start.width, end.width)
        val titleWidth = (constraints.maxWidth - 2 * (side + if (side > 0) gap else 0)).coerceAtLeast(0)
        val titlePlaceable = measurables[2].measure(loose.copy(maxWidth = titleWidth))
        val height = maxOf(constraints.minHeight, start.height, end.height, titlePlaceable.height)
        layout(constraints.maxWidth, height) {
            start.placeRelative(0, (height - start.height) / 2)
            end.placeRelative(constraints.maxWidth - end.width, (height - end.height) / 2)
            titlePlaceable.placeRelative((constraints.maxWidth - titlePlaceable.width) / 2, (height - titlePlaceable.height) / 2)
        }
    }
}

/** iOS round Back button: a 46dp glass circle with a hairline edge and a soft shadow. */
@Composable
fun GlassBackButton(onClick: () -> Unit, modifier: Modifier = Modifier) {
    val glass = LocalGlassPalette.current
    val shape = CircleShape
    Box(
        modifier = modifier
            .size(46.dp)
            .glassPanelShadow(shape)
            .clip(shape)
            .background(glass.glassStrong, shape)
            .clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            Icons.AutoMirrored.Outlined.ArrowBack,
            contentDescription = stringResource(R.string.back),
            tint = glass.text,
            modifier = Modifier.size(20.dp),
        )
    }
}

/**
 * A full sub-screen: [SubScreenTopBar], then [content] centered at the readable width, then an
 * optional pinned [bottomBar] (for a screen's single filled primary action). Content owns its
 * own scrolling and the 16dp side gutter.
 */
@Composable
fun SubScreen(
    title: String,
    onBack: (() -> Unit)?,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    backButtonModifier: Modifier = Modifier,
    actions: @Composable RowScope.() -> Unit = {},
    bottomBar: (@Composable () -> Unit)? = null,
    content: @Composable BoxScope.() -> Unit,
) {
    Column(modifier.fillMaxSize()) {
        SubScreenTopBar(title = title, onBack = onBack, subtitle = subtitle, backButtonModifier = backButtonModifier, actions = actions)
        Box(
            Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentAlignment = Alignment.TopCenter,
        ) {
            Box(
                Modifier
                    .widthIn(max = GeistSizes.readableContentMaxWidth)
                    .fillMaxSize(),
                content = content,
            )
        }
        bottomBar?.invoke()
    }
}
