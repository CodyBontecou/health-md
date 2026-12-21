package com.healthmd.presentation.settings

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.runtime.*
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import com.healthmd.BuildConfig
import com.healthmd.R
import com.healthmd.domain.model.CustomFrontmatterField
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.HealthDataFields
import com.healthmd.domain.model.MetricFieldChoice
import com.healthmd.presentation.common.SecondaryButton
import com.healthmd.presentation.common.SubScreenTopBar
import com.healthmd.presentation.theme.GeistSizes
import com.healthmd.presentation.theme.GeistSpacing
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.LocalGeistColors

@OptIn(ExperimentalFoundationApi::class, ExperimentalComposeUiApi::class)
@Composable
fun FrontmatterCustomizationScreen(
    configuration: FrontmatterConfiguration,
    onConfigurationChanged: (FrontmatterConfiguration) -> Unit,
    onBack: () -> Unit,
    initialFocusTag: String? = null,
    /**
     * The profile's metrics. When set, only their fields are listed (#465): the profile's metric
     * selection alone decides which metrics a note holds, so switching on a field of a metric it
     * does not export could not add the metric. Their key conflicts are left out too, since
     * they're never written. Null lists and checks every field.
     */
    exportedMetricIds: Set<String>? = null,
) {
    var search by remember { mutableStateOf("") }
    var customFieldKey by remember { mutableStateOf("") }
    var customFieldValue by remember { mutableStateOf("") }
    var placeholderKey by remember { mutableStateOf("") }

    val normalizedConfiguration = remember(configuration) { configuration.withDefaultFields() }
    val conflicts = normalizedConfiguration.conflictingOutputKeys(exportedMetricIds)
    val reviewRequester = remember(initialFocusTag) { BringIntoViewRequester() }
    var reviewReady by remember(initialFocusTag) { mutableStateOf(false) }
    var reviewApplied by remember(initialFocusTag) { mutableStateOf(false) }
    fun Modifier.reviewTarget(tag: String): Modifier = if (initialFocusTag == tag) {
        bringIntoViewRequester(reviewRequester).onGloballyPositioned { reviewReady = true }
    } else this
    LaunchedEffect(initialFocusTag, reviewReady) {
        if (reviewReady && !reviewApplied) {
            reviewApplied = true
            reviewRequester.bringIntoView()
        }
    }

    Box(Modifier.fillMaxSize().imePadding().then(if (BuildConfig.DEBUG) Modifier.semantics { testTagsAsResourceId = true } else Modifier), contentAlignment = Alignment.TopCenter) {
        Column(
            modifier = Modifier.widthIn(max = GeistSizes.readableContentMaxWidth).fillMaxSize()
                .testTag(FrontmatterCustomizationTags.BODY)
                .verticalScroll(rememberScrollState()),
        ) {
            // Back shares the scroll area so navigation does not reserve scarce
            // keyboard/landscape height.
            SubScreenTopBar(title = stringResource(R.string.frontmatter_customization_title), onBack = onBack, backButtonModifier = Modifier.testTag(FrontmatterCustomizationTags.BACK))
            Column(
                Modifier.fillMaxWidth().padding(
                    start = GeistSpacing.space4, end = GeistSpacing.space4, bottom = GeistSpacing.space8,
                ),
            ) {
                if (conflicts.isNotEmpty()) {
                    Text(stringResource(R.string.frontmatter_key_conflict_inline),
                        style = GeistType.copy13, color = LocalGeistColors.current.red.c900,
                        modifier = Modifier.fillMaxWidth().testTag("frontmatter.keyConflict"))
                }
                SettingsGroup(
                    title = stringResource(R.string.frontmatter_key_style_section),
                    rows = listOf { _ ->
                        FrontmatterCustomizationKeyStyles(normalizedConfiguration.keyStyle) { style ->
                            onConfigurationChanged(normalizedConfiguration.withKeyStyle(style))
                        }
                    },
                )

                SettingsGroup(
                    title = stringResource(R.string.frontmatter_date_type_section),
                    rows = listOf(
                        { shape ->
                            FrontmatterCustomizationGroupRow(shape, contentPadding = false) {
                                FrontmatterCustomizationToggle(
                                    label = stringResource(R.string.frontmatter_include_date),
                                    checked = normalizedConfiguration.includeDate,
                                    tag = FrontmatterCustomizationTags.DATE_TOGGLE,
                                    onCheckedChange = { onConfigurationChanged(normalizedConfiguration.copy(includeDate = it)) },
                                )
                                if (normalizedConfiguration.includeDate) {
                                    FrontmatterCustomizationTextField(
                                        label = stringResource(R.string.frontmatter_date_key),
                                        value = normalizedConfiguration.customDateKey,
                                        onValueChange = { onConfigurationChanged(normalizedConfiguration.copy(customDateKey = it)) },
                                        tag = FrontmatterCustomizationTags.DATE_KEY,
                                        modifier = Modifier.rowFieldInset().reviewTarget(FrontmatterCustomizationTags.DATE_KEY),
                                    )
                                }
                            }
                        },
                        { shape ->
                            FrontmatterCustomizationGroupRow(shape, contentPadding = false) {
                                FrontmatterCustomizationToggle(
                                    label = stringResource(R.string.frontmatter_include_type),
                                    checked = normalizedConfiguration.includeType,
                                    tag = FrontmatterCustomizationTags.TYPE_TOGGLE,
                                    onCheckedChange = { onConfigurationChanged(normalizedConfiguration.copy(includeType = it)) },
                                )
                                if (normalizedConfiguration.includeType) {
                                    Column(Modifier.rowFieldInset(), verticalArrangement = Arrangement.spacedBy(GeistSpacing.space3)) {
                                        FrontmatterCustomizationTextField(
                                            label = stringResource(R.string.frontmatter_type_key),
                                            value = normalizedConfiguration.customTypeKey,
                                            onValueChange = { onConfigurationChanged(normalizedConfiguration.copy(customTypeKey = it)) },
                                            tag = FrontmatterCustomizationTags.TYPE_KEY, imeAction = ImeAction.Next,
                                            modifier = Modifier.reviewTarget(FrontmatterCustomizationTags.TYPE_KEY),
                                        )
                                        FrontmatterCustomizationTextField(
                                            label = stringResource(R.string.frontmatter_type_value),
                                            value = normalizedConfiguration.customTypeValue,
                                            onValueChange = { onConfigurationChanged(normalizedConfiguration.copy(customTypeValue = it)) },
                                            tag = FrontmatterCustomizationTags.TYPE_VALUE,
                                        )
                                    }
                                }
                            }
                        },
                    ),
                )

                val customGroup = stringResource(R.string.frontmatter_custom_fields_section)
                val customEntries = normalizedConfiguration.customFields.toSortedMap().toList()
                SettingsGroup(
                    title = customGroup,
                    rows = listOf<@Composable (Shape) -> Unit> { shape ->
                        FrontmatterCustomizationGroupRow(shape) {
                            FrontmatterCustomizationInputPair(
                                keyField = { modifier ->
                                    FrontmatterCustomizationTextField(
                                        label = stringResource(R.string.frontmatter_field_key),
                                        value = customFieldKey, onValueChange = { customFieldKey = it },
                                        modifier = modifier.reviewTarget(FrontmatterCustomizationTags.CUSTOM_KEY),
                                        context = customGroup, tag = FrontmatterCustomizationTags.CUSTOM_KEY,
                                        imeAction = ImeAction.Next,
                                    )
                                },
                                valueField = { modifier ->
                                    FrontmatterCustomizationTextField(
                                        label = stringResource(R.string.frontmatter_field_value),
                                        value = customFieldValue, onValueChange = { customFieldValue = it },
                                        modifier = modifier, context = customGroup, tag = FrontmatterCustomizationTags.CUSTOM_VALUE,
                                    )
                                },
                            )
                            SecondaryButton(
                                text = stringResource(R.string.a11y_frontmatter_add_custom_field),
                                icon = Icons.Outlined.Add,
                                modifier = Modifier.fillMaxWidth().testTag(FrontmatterCustomizationTags.CUSTOM_ADD),
                                onClick = {
                                    val key = customFieldKey.trim()
                                    if (key.isNotEmpty()) {
                                        onConfigurationChanged(
                                            normalizedConfiguration.copy(
                                                customFields = normalizedConfiguration.customFields + (key to customFieldValue.trim()),
                                            )
                                        )
                                        customFieldKey = ""
                                        customFieldValue = ""
                                    }
                                },
                            )
                        }
                    } + customEntries.map { (key, value) ->
                        { shape ->
                            FrontmatterCustomizationEntry(
                                title = key, subtitle = value,
                                tag = FrontmatterCustomizationTags.custom(key),
                                shape = shape,
                                deleteDescription = stringResource(R.string.a11y_frontmatter_delete_custom_field, key),
                                onDelete = {
                                    onConfigurationChanged(normalizedConfiguration.copy(customFields = normalizedConfiguration.customFields - key))
                                },
                            )
                        }
                    },
                )

                val placeholderGroup = stringResource(R.string.frontmatter_placeholder_fields_section)
                val placeholders = normalizedConfiguration.placeholderFields.sorted()
                SettingsGroup(
                    title = placeholderGroup,
                    rows = listOf<@Composable (Shape) -> Unit> { shape ->
                        FrontmatterCustomizationGroupRow(shape) {
                            FrontmatterCustomizationTextField(
                                label = stringResource(R.string.frontmatter_field_key),
                                value = placeholderKey, onValueChange = { placeholderKey = it },
                                context = placeholderGroup, tag = FrontmatterCustomizationTags.PLACEHOLDER_KEY,
                                modifier = Modifier.fillMaxWidth().reviewTarget(FrontmatterCustomizationTags.PLACEHOLDER_KEY),
                            )
                            SecondaryButton(
                                text = stringResource(R.string.a11y_frontmatter_add_placeholder_field),
                                icon = Icons.Outlined.Add,
                                modifier = Modifier.fillMaxWidth().testTag(FrontmatterCustomizationTags.PLACEHOLDER_ADD),
                                onClick = {
                                    val key = placeholderKey.trim()
                                    if (key.isNotEmpty() && key !in normalizedConfiguration.placeholderFields) {
                                        onConfigurationChanged(
                                            normalizedConfiguration.copy(
                                                placeholderFields = (normalizedConfiguration.placeholderFields + key).sorted(),
                                            )
                                        )
                                        placeholderKey = ""
                                    }
                                },
                            )
                        }
                    } + placeholders.map { key ->
                        { shape ->
                            FrontmatterCustomizationEntry(
                                title = key, subtitle = stringResource(R.string.frontmatter_placeholder_value),
                                tag = FrontmatterCustomizationTags.placeholder(key),
                                shape = shape,
                                deleteDescription = stringResource(R.string.a11y_frontmatter_delete_placeholder_field, key),
                                onDelete = {
                                    onConfigurationChanged(normalizedConfiguration.copy(placeholderFields = normalizedConfiguration.placeholderFields - key))
                                },
                            )
                        }
                    },
                )

                // Metrics are chosen per profile only; these switches place their fields (#465).
                Text(
                    stringResource(R.string.frontmatter_fields_ownership_note),
                    style = GeistType.copy13,
                    color = LocalGeistColors.current.secondary,
                    modifier = Modifier.fillMaxWidth().padding(top = GeistSpacing.space4)
                        .testTag(FrontmatterCustomizationTags.OWNERSHIP_NOTE),
                )
                // Fields of a metric with several are switched with the metric, in Metrics (#546).
                Text(
                    stringResource(R.string.frontmatter_fields_chosen_in_metrics_note),
                    style = GeistType.copy13,
                    color = LocalGeistColors.current.secondary,
                    modifier = Modifier.fillMaxWidth().padding(top = GeistSpacing.space2)
                        .testTag(FrontmatterCustomizationTags.METRICS_CHOICE_NOTE),
                )
                val metricGroup = stringResource(R.string.frontmatter_metric_fields_section)
                val filteredFields = normalizedConfiguration.fields.filter { field ->
                    (exportedMetricIds == null || HealthDataFields.profileExportsFrontmatterField(field.originalKey, exportedMetricIds)) &&
                        (search.isBlank() || field.originalKey.contains(search, ignoreCase = true) || field.customKey.contains(search, ignoreCase = true))
                }
                SettingsGroup(
                    title = metricGroup,
                    rows = listOf<@Composable (Shape) -> Unit> { shape ->
                        FrontmatterCustomizationGroupRow(shape) {
                            FrontmatterCustomizationTextField(
                                label = stringResource(R.string.search), value = search, onValueChange = { search = it },
                                context = metricGroup,
                                tag = FrontmatterCustomizationTags.SEARCH, identifier = false,
                                modifier = Modifier.fillMaxWidth().reviewTarget(FrontmatterCustomizationTags.SEARCH),
                            )
                        }
                    } + filteredFields.map { field ->
                        { shape ->
                            key(field.originalKey) {
                                FrontmatterCustomizationMetric(
                                    field = field,
                                    shape = shape,
                                    hasKeyConflict = field.isEnabled && field.outputKey in conflicts,
                                    chosenInMetrics = MetricFieldChoice.isChosenInMetrics(field.originalKey),
                                    modifier = Modifier.reviewTarget(FrontmatterCustomizationTags.outputKey(field.originalKey)),
                                    onEnabledChanged = { enabled ->
                                        onConfigurationChanged(normalizedConfiguration.updateField(field.originalKey) { it.copy(isEnabled = enabled) })
                                    },
                                    onCustomKeyChanged = { key ->
                                        onConfigurationChanged(normalizedConfiguration.updateField(field.originalKey) { it.copy(customKey = key) })
                                    },
                                )
                            }
                        }
                    },
                )
            }
        }
    }
}

/** Inputs under a whole-row switch take the row's 16dp inset. */
private fun Modifier.rowFieldInset(): Modifier =
    fillMaxWidth().padding(start = GeistSpacing.space4, end = GeistSpacing.space4, bottom = GeistSpacing.space4)

private fun FrontmatterConfiguration.withDefaultFields(): FrontmatterConfiguration {
    val existingByKey = fields.associateBy { it.originalKey }
    val normalized = HealthDataFields.allKeys.map { key -> existingByKey[key] ?: CustomFrontmatterField(key, keyStyle.apply(key)) }
    return copy(fields = normalized)
}

private fun FrontmatterConfiguration.updateField(
    originalKey: String,
    transform: (CustomFrontmatterField) -> CustomFrontmatterField,
): FrontmatterConfiguration = withDefaultFields().copy(
    fields = withDefaultFields().fields.map { field ->
        if (field.originalKey == originalKey) transform(field) else field
    },
)
