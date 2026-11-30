package com.healthmd.presentation.accessibility

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.healthmd.R
import com.healthmd.presentation.common.ConfigurationProtectionTestTags
import com.healthmd.presentation.common.ConfigurationProtectionUi
import com.healthmd.presentation.common.LocalConfigurationProtection
import com.healthmd.presentation.export.DateFieldValueStyle
import com.healthmd.presentation.export.DateRangeOption
import com.healthmd.presentation.export.DateRangeSelectionSection
import com.healthmd.presentation.export.ExportDateControlTags
import com.healthmd.presentation.schedule.ScheduleHistoryHeading
import com.healthmd.presentation.schedule.ScheduleHistoryTags
import com.healthmd.presentation.settings.SettingsRow
import com.healthmd.presentation.settings.SettingsValueRow
import com.healthmd.presentation.settings.groupRowShape
import com.healthmd.presentation.theme.AppColors
import com.healthmd.presentation.theme.GeistAdaptiveLayout
import com.healthmd.presentation.theme.GeistDarkColors
import com.healthmd.presentation.theme.GeistLightColors
import com.healthmd.presentation.theme.GeistMono
import com.healthmd.presentation.theme.GeistType
import com.healthmd.presentation.theme.Spacing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/** Real stateless controls only: no ViewModels, repositories, calendar windows, or device settings. */
@RunWith(Parameterized::class)
class SecondaryControlsAccessibilityTest(display: AccessibilityDisplayCase) : AccessibilityTestHarness(display) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun displays() = accessibilityDisplays()

        /** Near the leading edge, where the field's label starts. */
        private const val LABEL_EDGE = 0.1f

        /** Past the middle, over the displayed date. */
        private const val VALUE_MIDDLE = 0.6f
    }

    private val presets = listOf(
        DateRangeOption.Yesterday to R.string.date_option_yesterday,
        DateRangeOption.Last7Days to R.string.date_option_last_7_days,
        DateRangeOption.Last30Days to R.string.date_option_last_30_days,
        DateRangeOption.Custom to R.string.date_option_custom,
    )

    @Test
    fun destinationDetailsStackValuesWithoutCrushingLabelsInAnExpandedDetailPane() {
        val timestamp = "3 days ago, 10:31 AM"
        val folder = "Documents/Health/Exports"
        var opens = 0
        setContent {
            ScrollFixture {
                Column(Modifier.width(228.dp)) {
                    SettingsValueRow(groupRowShape(0, 1), "Last write", timestamp)
                    SettingsRow(
                        shape = groupRowShape(0, 1),
                        title = "Subfolder",
                        trailing = folder,
                        icon = null,
                        onClick = { opens++ },
                    )
                }
            }
        }

        listOf("Last write" to timestamp, "Subfolder" to folder).forEach { (label, value) ->
            val title = compose.onNodeWithText(label, useUnmergedTree = true).performScrollTo()
            val detail = compose.onNodeWithText(value, useUnmergedTree = true).performScrollTo()
            assertTextFits(title, GeistType.label16.fontSize)
            assertTextFits(detail, GeistType.label14.fontSize)
            val titleBounds = title.getUnclippedBoundsInRoot()
            val detailBounds = detail.getUnclippedBoundsInRoot()
            assertTrue("The value must sit below the readable label in a narrow pane",
                detailBounds.top >= titleBounds.bottom)
            if (display.language == "ar") {
                assertEquals(titleBounds.right, detailBounds.right)
            } else {
                assertEquals(titleBounds.left, detailBounds.left)
            }
        }
        compose.onNodeWithText(folder).performClick()
        compose.runOnIdle { assertEquals(1, opens) }
    }

    @Test
    fun datePresetsKeepFullLabelsExclusiveSelectionAndCallbackIdentity() {
        val selected = mutableStateOf(DateRangeOption.Yesterday)
        val calls = mutableListOf<DateRangeOption>()
        setContent {
            ScrollFixture {
                DateRangeSelectionSection(
                    selectedOption = selected.value,
                    startDate = LocalDate.of(2024, 9, 30),
                    endDate = LocalDate.of(2025, 12, 31),
                    onOptionSelected = { calls += it; selected.value = it },
                    onStartDateClick = { error("A preset must not open the start picker") },
                    onEndDateClick = { error("A preset must not open the end picker") },
                )
            }
        }

        assertPresetStates(DateRangeOption.Yesterday)
        presets.forEachIndexed { index, (option, _) ->
            // Includes tapping the already-selected Yesterday preset; every tap still calls once.
            compose.onNodeWithTag(ExportDateControlTags.preset(option)).performScrollTo()
                .assertFullyVisible().assertMinimumTouchTarget().performTouchInput {
                    click(Offset(width * 0.1f, height * 0.5f))
                }
            compose.runOnIdle {
                assertEquals(option, selected.value)
                assertEquals(presets.take(index + 1).map { it.first }, calls)
            }
            assertPresetStates(option)
            val start = compose.onNodeWithTag(ExportDateControlTags.START_DATE)
            val end = compose.onNodeWithTag(ExportDateControlTags.END_DATE)
            if (option == DateRangeOption.Custom) {
                start.assertExists()
                end.assertExists()
            } else {
                start.assertDoesNotExist()
                end.assertDoesNotExist()
            }
        }
        compose.onNodeWithText(text(R.string.export_dates_heading)).performScrollTo().assertFullyVisible()
        settleAndCapture("secondary-dates")
    }

    @Test
    fun customDatesGiveLabelsAndValuesFullWidthAndOneWholeRowAction() {
        val start = mutableStateOf(LocalDate.of(2024, 9, 30))
        val end = mutableStateOf(LocalDate.of(2025, 12, 31))
        val calls = mutableListOf<String>()
        setContent {
            ScrollFixture {
                DateRangeSelectionSection(
                    selectedOption = DateRangeOption.Custom,
                    startDate = start.value,
                    endDate = end.value,
                    onOptionSelected = { error("A date row must not invoke a preset callback") },
                    onStartDateClick = { calls += "start"; start.value = LocalDate.of(2024, 10, 1) },
                    onEndDateClick = { calls += "end"; end.value = LocalDate.of(2026, 1, 1) },
                )
            }
        }

        assertDateRow(ExportDateControlTags.START_DATE, R.string.date_from_label, start.value)
        capture("secondary-custom-start")
        assertDateRow(ExportDateControlTags.END_DATE, R.string.date_to_label, end.value)
        capture("secondary-custom-end")
        assertDateFieldsShareTheWidth()
        // Both the label edge and the displayed value activate the single field button.
        tapDateField(ExportDateControlTags.START_DATE, LABEL_EDGE)
        compose.runOnIdle {
            assertEquals(listOf("start"), calls)
            assertEquals(LocalDate.of(2024, 10, 1), start.value)
            assertEquals(LocalDate.of(2025, 12, 31), end.value)
        }
        assertDateRow(ExportDateControlTags.START_DATE, R.string.date_from_label, start.value)
        tapDateField(ExportDateControlTags.END_DATE, LABEL_EDGE)
        compose.runOnIdle {
            assertEquals(listOf("start", "end"), calls)
            assertEquals(LocalDate.of(2026, 1, 1), end.value)
        }
        assertDateRow(ExportDateControlTags.END_DATE, R.string.date_to_label, end.value)
        tapDateField(ExportDateControlTags.START_DATE, VALUE_MIDDLE)
        tapDateField(ExportDateControlTags.END_DATE, VALUE_MIDDLE)
        compose.runOnIdle { assertEquals(listOf("start", "end", "start", "end"), calls) }
    }

    @Test
    fun historyHeadingSeparatesTheReadableTitleAndLabeledClearButton() {
        var requests = 0
        setContent {
            ScrollFixture {
                ScheduleHistoryHeading(onRequestClearHistory = { requests++ })
            }
        }
        compose.onNodeWithTag(ScheduleHistoryTags.HEADING).performScrollTo().assertFullyVisible()
        val title = compose.onNodeWithTag(ScheduleHistoryTags.TITLE, useUnmergedTree = true)
        val clear = compose.onNodeWithTag(ScheduleHistoryTags.CLEAR)
        val clearText = actualText(ScheduleHistoryTags.CLEAR, text(R.string.action_clear_history))
        title.assertTextEquals(text(R.string.section_export_history))
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        clear.assertHasClickAction().assertMinimumTouchTarget().assertFullyVisible()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
            .assertTextEquals(text(R.string.action_clear_history))
        compose.onAllNodes(hasClickAction()).assertCountEquals(1)
        assertTextFits(title, GeistType.heading16.fontSize)
        assertTextFits(clearText, GeistType.heading14.fontSize)
        assertReadableAccent(title)
        assertReadableAccent(clearText)

        val titleBounds = title.getUnclippedBoundsInRoot()
        val clearBounds = clear.getUnclippedBoundsInRoot()
        if (GeistAdaptiveLayout.stackDetailedControls(display.width - 32f, display.fontScale)) {
            assertTrue("Clear is below, not beside, the full-width title",
                clearBounds.top - titleBounds.bottom >= Spacing.xs - 1.dp)
            assertEquals(titleBounds.left, clearBounds.left)
            assertEquals(titleBounds.right, clearBounds.right)
        } else {
            assertTrue("Title and action have a gap in either layout direction",
                maxOf(titleBounds.left, clearBounds.left) - minOf(titleBounds.right, clearBounds.right) >= Spacing.md - 1.dp)
        }
        capture("secondary-history")
        clear.performTouchInput { click(Offset(width * 0.1f, height * 0.5f)) }
        compose.runOnIdle { assertEquals(1, requests) }
    }

    @Test
    fun protectedHistoryClearBlocksPointersAndUnlockedClearOnlyRequestsConfirmation() {
        val locked = mutableStateOf(false)
        val confirmationRequested = mutableStateOf(false)
        val history = mutableStateOf(listOf("synthetic-history-entry"))
        val originalHistory = history.value
        val calls = mutableListOf<String>()
        setContent {
            ScrollFixture {
                CompositionLocalProvider(
                    LocalConfigurationProtection provides ConfigurationProtectionUi(locked.value, { calls += "blocked" }),
                ) {
                    val protection = LocalConfigurationProtection.current
                    // The same screen-owned attempt path, with synthetic confirmation state only.
                    val attemptConfigurationChange: (() -> Unit) -> Unit = { action ->
                        if (protection.enabled) protection.onBlockedChange() else action()
                    }
                    ScheduleHistoryHeading(onRequestClearHistory = {
                        attemptConfigurationChange {
                            calls += "request-confirmation"
                            confirmationRequested.value = true
                        }
                    })
                }
            }
        }
        compose.onNodeWithTag(ScheduleHistoryTags.HEADING).performScrollTo().assertFullyVisible()
        val clear = compose.onNodeWithTag(ScheduleHistoryTags.CLEAR)
        clear.assertFullyVisible().assertMinimumTouchTarget().performTouchInput { click() }
        val childBounds = clear.fetchSemanticsNode().boundsInRoot
        compose.runOnIdle {
            assertEquals(listOf("request-confirmation"), calls)
            assertTrue(confirmationRequested.value)
            assertSame("The heading cannot delete history directly", originalHistory, history.value)
            confirmationRequested.value = false
            locked.value = true
        }
        clear.assertDoesNotExist()
        val blocked = compose.onNodeWithTag(ConfigurationProtectionTestTags.PROTECTED_REGION)
        blocked.assertFullyVisible().assertMinimumTouchTarget().assertHasClickAction()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
            .assertContentDescriptionEquals(text(R.string.configuration_protection_blocked_title))
        assertEquals("Protection covers the measured clear button in a scrolling column",
            childBounds, blocked.fetchSemanticsNode().boundsInRoot)
        val viewport = compose.onNodeWithTag(VIEWPORT).fetchSemanticsNode().boundsInRoot
        // Tap the real child's old coordinates, not a semantics action that could bypass an overlay.
        compose.onNodeWithTag(VIEWPORT).performTouchInput {
            click(Offset(childBounds.center.x - viewport.left, childBounds.center.y - viewport.top))
        }
        compose.runOnIdle {
            assertEquals(listOf("request-confirmation", "blocked"), calls)
            assertFalse(confirmationRequested.value)
            assertSame(originalHistory, history.value)
            locked.value = false
        }
        blocked.assertDoesNotExist()
        clear.performScrollTo().assertFullyVisible().assertMinimumTouchTarget()
            .performTouchInput { click(Offset(width * 0.9f, height * 0.5f)) }
        compose.runOnIdle {
            assertEquals(listOf("request-confirmation", "blocked", "request-confirmation"), calls)
            assertTrue(confirmationRequested.value)
            assertSame("Deletion is reserved for the unchanged confirmation flow", originalHistory, history.value)
        }
    }

    @Composable
    private fun ScrollFixture(content: @Composable () -> Unit) {
        Column(
            Modifier.fillMaxSize().background(AppColors.bgPrimary)
                .verticalScroll(rememberScrollState()).padding(Spacing.md),
        ) {
            // Force scroll reachability checks even for the small history heading on a tall display.
            Spacer(Modifier.height(display.height.dp))
            content()
        }
    }

    private fun assertPresetStates(selected: DateRangeOption) {
        compose.onAllNodes(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.RadioButton))
            .assertCountEquals(4)
        compose.onAllNodes(SemanticsMatcher.expectValue(SemanticsProperties.Selected, true))
            .assertCountEquals(1)
        presets.forEach { (option, id) ->
            val tag = ExportDateControlTags.preset(option)
            val button = compose.onNodeWithTag(tag).performScrollTo()
                .assertFullyVisible().assertMinimumTouchTarget().assertHasClickAction()
                .assertTextEquals(text(id))
            if (option == selected) button.assertIsSelected() else button.assertIsNotSelected()
            val label = actualText(tag, text(id))
            assertTextFits(label, GeistType.button14.fontSize)
            // The board/iOS redesign uses one connected segmented row with no selection check:
            // each label stays whole inside its own segment, and segments stay inside the row.
            val buttonBounds = button.getUnclippedBoundsInRoot()
            val labelBounds = label.getUnclippedBoundsInRoot()
            assertTrue("The label stays inside its segment",
                labelBounds.left >= buttonBounds.left - 1.dp && labelBounds.right <= buttonBounds.right + 1.dp)
            val group = compose.onNodeWithTag(ExportDateControlTags.PRESETS).getUnclippedBoundsInRoot()
            assertTrue("Segments stay inside the row",
                buttonBounds.left >= group.left - 1.dp && buttonBounds.right <= group.right + 1.dp)
        }
    }

    /**
     * The redesigned From/To control is an outlined field. It is one button that announces its
     * label and date, never a read-only text field or a second accessibility stop.
     */
    private fun assertDateRow(tag: String, labelId: Int, date: LocalDate) {
        compose.onNodeWithTag(tag).performScrollTo().assertFullyVisible().assertMinimumTouchTarget()
            .assertHasClickAction().assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
            .assertContentDescriptionEquals("${text(labelId)}, ${mediumDate(date)}")
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.EditableText))
            .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.Focused))
        // Dates are tabular data and render in Geist Mono (apps/android/AGENTS.md). The field's
        // text is cleared from the semantics tree, so the style it draws with is checked directly.
        assertEquals(GeistMono, DateFieldValueStyle.fontFamily)
        // Accessibility services read the merged tree: the field exposes no child stops there.
        compose.onAllNodes(hasAnyAncestor(hasTestTag(tag))).assertCountEquals(0)
    }

    private fun assertDateFieldsShareTheWidth() {
        val start = compose.onNodeWithTag(ExportDateControlTags.START_DATE).getUnclippedBoundsInRoot()
        val end = compose.onNodeWithTag(ExportDateControlTags.END_DATE).getUnclippedBoundsInRoot()
        assertEquals("From and To get equal widths", (start.right - start.left).value, (end.right - end.left).value, 1f)
        if (start.top == end.top) {
            assertTrue("Side-by-side fields do not overlap",
                maxOf(start.left, end.left) >= minOf(start.right, end.right))
        } else {
            assertEquals("Stacked fields share the full width", start.left, end.left)
            assertTrue("Stacked fields do not overlap", end.top >= start.bottom)
        }
    }

    /**
     * Taps [fraction] of the way across the field from its leading edge, where the label starts.
     * Arabic lays the field out right to left, so the fraction is mirrored there.
     */
    private fun tapDateField(tag: String, fraction: Float) {
        val fromLeft = if (display.language == "ar") 1f - fraction else fraction
        compose.onNodeWithTag(tag).performScrollTo().assertFullyVisible().performTouchInput {
            click(Offset(width * fromLeft, height * 0.5f))
        }
    }

    private fun actualText(tag: String, label: String) = compose.onNode(
        hasText(label) and hasAnyAncestor(hasTestTag(tag)) and
            SemanticsMatcher.keyIsDefined(SemanticsActions.GetTextLayoutResult),
        useUnmergedTree = true,
    )

    private fun mediumDate(date: LocalDate): String = date.format(
        DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(Locale.forLanguageTag(display.language)),
    )

    private fun textLayout(node: SemanticsNodeInteraction): TextLayoutResult {
        val results = mutableListOf<TextLayoutResult>()
        node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(results) }
        return results.single()
    }

    private fun assertReadableAccent(node: SemanticsNodeInteraction) {
        val colors = if (display.dark) GeistDarkColors else GeistLightColors
        val foreground = textLayout(node).layoutInput.style.color
        assertEquals("The history heading and its enabled Clear action use the accent token, not disabled gray", colors.accent, foreground)
        assertTrue("Accent text meets AA on the actual synthetic background", contrast(foreground, colors.background100) >= 4.5)
    }

    private fun contrast(first: Color, second: Color): Double {
        val brighter = maxOf(first.luminance(), second.luminance())
        val darker = minOf(first.luminance(), second.luminance())
        return (brighter + 0.05) / (darker + 0.05)
    }

    private fun settleAndCapture(name: String) {
        compose.mainClock.advanceTimeBy(400)
        compose.waitForIdle()
        capture(name)
    }
}
