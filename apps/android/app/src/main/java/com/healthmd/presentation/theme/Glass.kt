package com.healthmd.presentation.theme

import androidx.compose.foundation.border
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Shape
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/**
 * The iOS glass design tokens (`apps/apple/HealthMd/Shared/Glass/GlassTokens.swift`, from
 * `docs/design/liquid-glass/tokens.json`), ported so Android screens match iOS. Android has no
 * live blur behind app content, so the translucent surfaces use iOS's solid variants where text
 * sits on them.
 */
@Immutable
data class GlassPalette(
    val bg: Color,
    val text: Color,
    val sec: Color,
    val muted: Color,
    val accent: Color,
    val accentInk: Color,
    val line: Color,
    val edge: Color,
    val glass: Color,
    val glassStrong: Color,
    val tint: Color,
    val ok: Color,
    val coral: Color,
    /** Soft drop shadow under floating glass (tab bar, cards). */
    val shadow: Color,
) {
    companion object {
        val light = GlassPalette(
            bg = Color(0xFFF2F2F5),
            text = Color(0xFF14101D),
            sec = Color(0xFF3B3550),
            muted = Color(0xFF575070),
            accent = Color(0xFF6A3FE0),
            accentInk = Color(0xFFFFFFFF),
            line = Color(0x1414101D),
            edge = Color(0x0F14101D),
            // iOS reduce-transparency light values: opaque, so text contrast never depends on
            // what scrolls behind.
            glass = Color(0xFFFAFAFC),
            glassStrong = Color(0xFFFFFFFF),
            tint = Color(0x296A3FE0),
            ok = Color(0xFF15803D),
            coral = Color(0xFFB93C0A),
            shadow = Color(0x2914101D),
        )

        val dark = GlassPalette(
            bg = Color(0xFF0E0E11),
            text = Color(0xFFFFFFFF),
            sec = Color(0xFFDAD4E8),
            muted = Color(0xFFB3ABC6),
            accent = Color(0xFFCDB6FF),
            accentInk = Color(0xFF1A0F33),
            line = Color(0x24FFFFFF),
            edge = Color(0xFF2E2E36),
            glass = Color(0xFF1C1C21),
            glassStrong = Color(0xFF28282F),
            tint = Color(0x4DCDB6FF),
            ok = Color(0xFF8BF0B4),
            coral = Color(0xFFFFA184),
            shadow = Color(0x66000000),
        )
    }
}

val LocalGlassPalette = staticCompositionLocalOf { GlassPalette.light }

/** iOS `GlassMetrics`, in dp. */
object GlassMetrics {
    val screenMargin = 16.dp
    val tabBarHeight = 62.dp
    /** Gap between the tab capsule and the round Export now button. */
    val tabBarSpacing = 10.dp
    /** Space between the floating bar and the gesture bar (iOS sits 26pt above its home indicator area). */
    val tabBarBottomGap = 10.dp
    val tabBarInnerPadding = 6.dp
    val tabMinWidth = 64.dp
    val tabIconSize = 22.dp
    val touchTarget = 44.dp
}

/**
 * The iOS panel's soft lift (`0 1px 2px` + `0 8px 24px` at 4–5%) and its hairline edge. A low,
 * tinted elevation approximates the wide, faint iOS shadow.
 */
fun Modifier.glassPanelShadow(shape: Shape): Modifier = composed {
    val glass = LocalGlassPalette.current
    this
        .shadow(6.dp, shape, clip = false, ambientColor = glass.shadow, spotColor = glass.shadow)
        .border(1.dp, glass.edge, shape)
}
