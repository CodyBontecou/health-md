package com.healthmd.presentation.metrics

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import com.healthmd.BuildConfig
import com.healthmd.R
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthMetrics
import com.healthmd.domain.model.MetricFieldChoice
import com.healthmd.presentation.common.AdaptiveActionPair
import com.healthmd.presentation.common.AppSwitch
import com.healthmd.presentation.common.SecondaryButton
import com.healthmd.presentation.common.SubScreenTopBar
import com.healthmd.presentation.i18n.localizedDisplayName
import com.healthmd.presentation.settings.groupRowShape
import com.healthmd.presentation.theme.GeistSizes
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors

internal object MetricFieldsTags {
    const val BODY = "metricFields.body"
    const val BACK = "metricFields.back"
    const val ALL = "metricFields.all"
    const val NONE = "metricFields.none"
    const val FOOTNOTE = "metricFields.footnote"
    fun field(key: String) = "metricFields.$key"
}

/**
 * "<Metric> fields" (#546): which of a metric's frontmatter fields are written as properties,
 * chosen with the metric instead of one by one in Format → Frontmatter Fields. The switches edit
 * each field's [com.healthmd.domain.model.CustomFrontmatterField.isEnabled], the storage Format
 * used, so saved profiles export the same data. Renaming stays in Format.
 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun MetricFieldsScreen(
    metricId: String,
    configuration: FrontmatterConfiguration,
    onConfigurationChanged: (FrontmatterConfiguration) -> Unit,
    onBack: () -> Unit,
) {
    val colors = LocalGeistColors.current
    val metric = HealthMetrics.allMetrics.firstOrNull { it.id == metricId }
    val keys = MetricFieldChoice.fieldKeys(metricId)
    Box(Modifier.fillMaxSize().then(if (BuildConfig.DEBUG) Modifier.semantics { testTagsAsResourceId = true } else Modifier), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier
                .widthIn(max = GeistSizes.readableContentMaxWidth)
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .testTag(MetricFieldsTags.BODY),
        ) {
            SubScreenTopBar(
                title = stringResource(R.string.metric_fields_title, metric?.localizedDisplayName() ?: metricId),
                onBack = onBack,
                backButtonModifier = Modifier.testTag(MetricFieldsTags.BACK),
            )
            Column(
                Modifier.fillMaxWidth().padding(start = GeistSpacing.space4, end = GeistSpacing.space4, bottom = GeistSpacing.space8),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                AdaptiveActionPair(
                    primaryAction = { modifier ->
                        SecondaryButton(
                            stringResource(R.string.metric_fields_all),
                            onClick = { onConfigurationChanged(MetricFieldChoice.withAllFields(configuration, metricId, true)) },
                            modifier = modifier.testTag(MetricFieldsTags.ALL),
                        )
                    },
                    secondaryAction = { modifier ->
                        SecondaryButton(
                            stringResource(R.string.metric_fields_none),
                            onClick = { onConfigurationChanged(MetricFieldChoice.withAllFields(configuration, metricId, false)) },
                            modifier = modifier.testTag(MetricFieldsTags.NONE),
                        )
                    },
                    modifier = Modifier.padding(bottom = GeistSpacing.space4),
                )
                keys.forEachIndexed { index, key ->
                    MetricFieldSwitch(
                        originalKey = key,
                        outputKey = MetricFieldChoice.outputKey(configuration, key),
                        checked = configuration.isFieldEnabled(key),
                        shape = groupRowShape(index, keys.size),
                        onCheckedChange = { onConfigurationChanged(MetricFieldChoice.withField(configuration, metricId, key, it)) },
                    )
                }
                Text(
                    stringResource(R.string.metric_fields_footnote),
                    style = GeistType.copy13,
                    color = colors.secondary,
                    modifier = Modifier.fillMaxWidth().padding(top = GeistSpacing.space3).testTag(MetricFieldsTags.FOOTNOTE),
                )
            }
        }
    }
}

/** One field: its key as written (monospace), the original key under a rename, and a switch. */
@Composable
private fun MetricFieldSwitch(
    originalKey: String,
    outputKey: String,
    checked: Boolean,
    shape: Shape,
    onCheckedChange: (Boolean) -> Unit,
) {
    val colors = LocalGeistColors.current
    val state = stringResource(if (checked) R.string.enabled else R.string.disabled)
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clip(shape)
            .background(colors.background200)
            .toggleable(value = checked, role = Role.Switch, onValueChange = onCheckedChange)
            .semantics { stateDescription = state }
            .testTag(MetricFieldsTags.field(originalKey))
            .padding(horizontal = GeistSpacing.space4, vertical = GeistSpacing.space2),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(GeistSpacing.space3),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(GeistSpacing.space1)) {
            Text(outputKey, style = GeistType.copy14Mono, color = colors.primary)
            if (outputKey != originalKey) {
                Text(originalKey, style = GeistType.label12Mono, color = colors.secondary)
            }
        }
        AppSwitch(checked = checked, onCheckedChange = null, modifier = Modifier.clearAndSetSemantics {})
    }
}
