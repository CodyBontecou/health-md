package com.healthmd.presentation.theme

import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.unit.sp
import com.healthmd.R

/** Bundled Geist Sans, kept for surfaces outside the Compose tree (widgets, PDF reports). */
val GeistSans = FontFamily(
    Font(R.font.geist_regular, FontWeight.Normal),
    Font(R.font.geist_medium, FontWeight.Medium),
    Font(R.font.geist_semibold, FontWeight.SemiBold),
)

/**
 * UI copy uses Inter, the open-licence face closest to iOS's SF Pro, so Android matches the iOS
 * app (DESIGN.md). One variable file covers every weight; scripts Inter lacks fall back to the
 * system fonts.
 */
@OptIn(ExperimentalTextApi::class)
val AppSans: FontFamily = FontFamily(
    listOf(FontWeight.Normal, FontWeight.Medium, FontWeight.SemiBold, FontWeight.Bold).map { weight ->
        Font(
            R.font.inter_variable,
            weight,
            variationSettings = FontVariation.Settings(FontVariation.weight(weight.weight)),
        )
    },
)

val GeistMono = FontFamily(
    Font(R.font.geist_mono_regular, FontWeight.Normal),
    Font(R.font.geist_mono_medium, FontWeight.Medium),
)

private fun geistSans(
    size: Int,
    lineHeight: Int,
    weight: FontWeight = FontWeight.Normal,
    letterSpacing: Float = 0f,
) = TextStyle(
    fontFamily = AppSans,
    fontSize = size.sp,
    fontWeight = weight,
    lineHeight = lineHeight.sp,
    letterSpacing = letterSpacing.sp,
)

private fun geistMono(
    size: Int,
    lineHeight: Int,
) = TextStyle(
    fontFamily = GeistMono,
    fontSize = size.sp,
    fontWeight = FontWeight.Normal,
    lineHeight = lineHeight.sp,
    // Mono shows file text verbatim: Geist Mono's contextual ligatures would draw a
    // frontmatter "---" as one dash, so only tabular figures stay on.
    fontFeatureSettings = "tnum, liga 0, calt 0",
)

/**
 * Typography tokens at the iOS text-style sizes (GlassTokens.swift and Apple's defaults): large
 * title 34, title 28/22/20, headline and body 17, subheadline 15, footnote 13, caption 12.
 * Inter is set without Material's extra tracking, like SF Pro. Token names are kept so screens
 * migrate without churn; each name's size moved to its nearest iOS style.
 */
object GeistType {
    val heading72 = geistSans(72, 80, FontWeight.Bold, -1.5f)
    val heading64 = geistSans(64, 72, FontWeight.Bold, -1.5f)
    val heading56 = geistSans(56, 64, FontWeight.Bold, -1.5f)
    val heading48 = geistSans(48, 56, FontWeight.Bold, -1f)
    val heading40 = geistSans(40, 48, FontWeight.Bold, -0.8f)
    /** iOS large title (screen titles). */
    val heading32 = geistSans(34, 41, FontWeight.Bold, -0.6f)
    val heading24 = geistSans(24, 30, FontWeight.SemiBold)
    val heading20 = geistSans(20, 25, FontWeight.SemiBold)
    /** iOS headline. */
    val heading16 = geistSans(17, 22, FontWeight.SemiBold)
    val heading14 = geistSans(15, 20, FontWeight.SemiBold)

    val button16 = geistSans(17, 22, FontWeight.SemiBold)
    val button14 = geistSans(15, 20, FontWeight.SemiBold)
    val button12 = geistSans(13, 18, FontWeight.SemiBold)

    val label20 = geistSans(20, 25)
    val label20Mono = geistMono(20, 32)
    val label18 = geistSans(17, 22)
    /** iOS body: row titles. */
    val label16 = geistSans(17, 22)
    /** iOS subheadline. */
    val label14 = geistSans(15, 20)
    /** iOS footnote: row subtitles and captions. */
    val label13 = geistSans(13, 18)
    val label12 = geistSans(12, 16, FontWeight.Medium)
    val label14Mono = geistMono(14, 20)
    val label13Mono = geistMono(13, 20)
    val label12Mono = geistMono(12, 16)

    val copy24 = geistSans(24, 32)
    val copy20 = geistSans(20, 28)
    val copy18 = geistSans(17, 24)
    /** iOS body. */
    val copy16 = geistSans(17, 22)
    val copy14 = geistSans(15, 20)
    val copy13 = geistSans(13, 18)
    val copy14Mono = geistMono(14, 20)
    val copy13Mono = geistMono(13, 18)
}

/** Material role mapping used by every screen; each role resolves to a named token. */
val Typography = Typography(
    displayLarge = GeistType.heading56,
    displayMedium = GeistType.heading48,
    displaySmall = GeistType.heading40,
    headlineLarge = GeistType.heading32,
    headlineMedium = GeistType.heading24,
    headlineSmall = GeistType.heading20,
    titleLarge = GeistType.heading20,
    titleMedium = GeistType.heading16,
    titleSmall = GeistType.heading14,
    bodyLarge = GeistType.copy16,
    bodyMedium = GeistType.copy14,
    bodySmall = GeistType.copy13,
    labelLarge = GeistType.button14,
    labelMedium = GeistType.label13,
    labelSmall = GeistType.label12,
)
