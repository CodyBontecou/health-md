package com.healthmd.presentation.clinic

import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.PauseCircle
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import com.healthmd.BuildConfig
import com.healthmd.R
import com.healthmd.domain.billing.ClinicDataType
import com.healthmd.presentation.common.PrimaryButton
import com.healthmd.presentation.common.SecondaryButton
import com.healthmd.presentation.diagnostics.ToolRow
import com.healthmd.presentation.diagnostics.ToolRows
import com.healthmd.presentation.theme.GeistRadii
import com.healthmd.presentation.theme.GeistSizes
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** Tones from the design's status icons and banners, on the app's tonal tokens. */
enum class ClinicTone { GOOD, WARN, BAD, INFO, PLAIN }

enum class ClinicIcon(val vector: ImageVector) {
    CHECK(Icons.Outlined.Check), CLOCK(Icons.Outlined.Schedule), LOCK(Icons.Outlined.Lock),
    OFFLINE(Icons.Outlined.WifiOff), PAUSE(Icons.Outlined.PauseCircle), INFO(Icons.Outlined.Info),
}

@Composable
private fun toneColors(tone: ClinicTone): Pair<Color, Color> {
    val colors = LocalGeistColors.current
    return when (tone) {
        ClinicTone.GOOD -> colors.green.c100 to colors.green.c900
        ClinicTone.WARN -> colors.amber.c100 to colors.amber.c900
        ClinicTone.BAD -> colors.red.c100 to colors.red.c900
        ClinicTone.INFO -> colors.brandSubtle to colors.brandOnSubtle
        ClinicTone.PLAIN -> colors.gray.c200 to colors.secondary
    }
}

/** Debug and e2e builds expose test tags as resource ids so Argent can select by id. */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
fun Modifier.clinicTestTags(): Modifier =
    if (BuildConfig.DEBUG) semantics { testTagsAsResourceId = true } else this

/** A scrollable page body with the 16dp gutter, as the other sub-screens use. */
@Composable
fun ClinicPage(tag: String, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).testTag(tag)
            .padding(start = GeistSpacing.space4, end = GeistSpacing.space4, bottom = GeistSpacing.space8),
        content = content,
    )
}

/** Eyebrow + large title (design: headline with a small brand label above). */
@Composable
fun ClinicHeadline(title: String, eyebrow: String? = null, body: String? = null, modifier: Modifier = Modifier) {
    val colors = LocalGeistColors.current
    Column(modifier.fillMaxWidth().padding(top = GeistSpacing.space4), verticalArrangement = Arrangement.spacedBy(GeistSpacing.space2)) {
        eyebrow?.let { Text(it, style = GeistType.label14, color = colors.brandPrimary, modifier = Modifier.testTag("clinic.eyebrow")) }
        Text(title, style = GeistType.heading24, color = colors.primary,
            modifier = Modifier.semantics { heading() }.testTag("clinic.title"))
        body?.let { Text(it, style = GeistType.copy16, color = colors.secondary) }
    }
}

/** Result pages (joined, expired, used, almost connected, sent, ended…): icon, title, text, actions. */
@Composable
fun ClinicStatusPage(
    tag: String,
    icon: ClinicIcon,
    tone: ClinicTone,
    title: String,
    body: String? = null,
    primary: Pair<String, () -> Unit>? = null,
    secondary: Pair<String, () -> Unit>? = null,
    busy: Boolean = false,
    rows: @Composable ColumnScope.() -> Unit = {},
) {
    val (background, foreground) = toneColors(tone)
    ClinicPage(tag) {
        Box(Modifier.padding(top = GeistSpacing.space8).size(56.dp).clip(CircleShape).background(background),
            contentAlignment = Alignment.Center) {
            Icon(icon.vector, contentDescription = null, tint = foreground, modifier = Modifier.size(28.dp))
        }
        ClinicHeadline(title, body = body)
        rows()
        primary?.let { (label, action) ->
            PrimaryButton(label, onClick = action, isLoading = busy,
                modifier = Modifier.padding(top = GeistSpacing.space8).testTag("clinic.primary"))
        }
        secondary?.let { (label, action) ->
            SecondaryButton(label, onClick = action, enabled = !busy,
                modifier = Modifier.fillMaxWidth().padding(top = GeistSpacing.space3).testTag("clinic.secondary"))
        }
    }
}

@Composable
fun ClinicBanner(text: String, tone: ClinicTone, modifier: Modifier = Modifier) {
    val (background, foreground) = toneColors(tone)
    Row(
        modifier.fillMaxWidth().padding(top = GeistSpacing.space4).clip(RoundedCornerShape(GeistRadii.medium))
            .background(background).padding(GeistSpacing.space4).testTag("clinic.banner"),
        horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space3),
    ) {
        Icon(Icons.Outlined.Info, contentDescription = null, tint = foreground, modifier = Modifier.size(GeistSizes.iconMedium))
        Text(text, style = GeistType.copy14, color = foreground)
    }
}

/** A label/value row; [locked] shows the lock for values the clinic sets. */
@Composable
fun ClinicValueRow(
    shape: Shape,
    title: String,
    value: String?,
    tag: String,
    locked: Boolean = false,
    mono: Boolean = false,
    onClick: (() -> Unit)? = null,
) {
    val colors = LocalGeistColors.current
    // A long value (a list of data types) goes under the title so the title keeps its width.
    if (value != null && value.length > STACKED_VALUE_LENGTH) {
        ToolRow(shape, title, modifier = Modifier.testTag(tag), subtitle = value, subtitleMono = mono, onClick = onClick,
            trailing = if (locked) { { Icon(Icons.Outlined.Lock, contentDescription = null, tint = colors.secondary,
                modifier = Modifier.size(GeistSizes.iconSmall)) } } else null)
        return
    }
    ToolRow(shape, title, modifier = Modifier.testTag(tag), onClick = onClick) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space2),
            modifier = Modifier.padding(start = GeistSpacing.space2)) {
            value?.let {
                Text(it, style = if (mono) GeistType.label13Mono else GeistType.label14, color = colors.secondary,
                    modifier = Modifier.testTag("$tag.value"))
            }
            if (locked) Icon(Icons.Outlined.Lock, contentDescription = null, tint = colors.secondary,
                modifier = Modifier.size(GeistSizes.iconSmall))
        }
    }
}

private const val STACKED_VALUE_LENGTH = 30

/** A list group with an optional label and footnote. */
@Composable
fun ClinicGroup(label: String?, footer: String? = null, rows: List<@Composable (Shape) -> Unit>) {
    val colors = LocalGeistColors.current
    label?.let {
        Text(it, style = GeistType.heading14, color = colors.brandPrimary,
            modifier = Modifier.padding(start = GeistSpacing.space4, top = GeistSpacing.space6, bottom = GeistSpacing.space2)
                .semantics { heading() })
    } ?: Box(Modifier.padding(top = GeistSpacing.space6))
    ToolRows(rows)
    footer?.let {
        Text(it, style = GeistType.copy13, color = colors.secondary,
            modifier = Modifier.padding(start = GeistSpacing.space4, end = GeistSpacing.space4, top = GeistSpacing.space2))
    }
}

@StringRes
fun ClinicDataType.label(): Int = when (this) {
    ClinicDataType.SLEEP -> R.string.clinic_connection_type_sleep
    ClinicDataType.HEART_RATE -> R.string.clinic_connection_type_heart_rate
    ClinicDataType.HEART_RATE_VARIABILITY -> R.string.clinic_connection_type_hrv
    ClinicDataType.STEPS -> R.string.clinic_connection_type_steps
    ClinicDataType.WORKOUTS -> R.string.clinic_connection_type_workouts
    ClinicDataType.BODY_MASS -> R.string.clinic_connection_type_body_mass
}

@Composable
fun typeList(types: List<ClinicDataType>): String = types.map { stringResource(it.label()) }.joinToString(", ")

/** `HH:MM` in the phone's short time style ("7:00 AM", "07:00"). */
@Composable
fun localTime(hhmm: String): String {
    val locale = LocalConfiguration.current.locales[0]
    return runCatching {
        LocalTime.parse(hhmm).format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale))
    }.getOrDefault(hhmm)
}

/** "Today, 7:05 AM", "Tomorrow, 7:00 AM" or a short date and time. */
@Composable
fun relativeDateTime(epochMillis: Long): String {
    val locale = LocalConfiguration.current.locales[0]
    val zone = ZoneId.systemDefault()
    val moment = Instant.ofEpochMilli(epochMillis).atZone(zone)
    val time = moment.toLocalTime().format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale))
    val today = LocalDate.now(zone)
    return when (moment.toLocalDate()) {
        today -> stringResource(R.string.clinic_connection_today_at, time)
        today.plusDays(1) -> stringResource(R.string.clinic_connection_tomorrow_at, time)
        else -> moment.format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(locale))
    }
}

@Composable
fun localDate(epochMillis: Long): String {
    val locale = LocalConfiguration.current.locales[0]
    return Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()).toLocalDate()
        .format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale))
}

/** The endpoint's host, as the design shows it ("intake.clinic.example"). */
fun endpointHost(endpoint: String?): String = endpoint?.let { runCatching { java.net.URI(it).host }.getOrNull() }.orEmpty()
