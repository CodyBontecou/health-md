package com.healthmd.presentation.schedule

import android.app.Application
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onAllNodesWithText
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.presentation.theme.HealthMdTheme
import com.healthmd.testing.createHostComposeRule
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The clinic pays for its own automation, so its card never asks the patient to subscribe. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w400dp-h2000dp", application = Application::class)
class AutomationCardClinicTest {
    @get:Rule val compose = createHostComposeRule()

    private fun render(managedBy: String?) = compose.setContent {
        HealthMdTheme {
            AutomationCard(
                profile = ExportProfile(
                    id = "clinic", name = "Example Clinic", settingsSnapshotJson = "snapshot",
                    target = ExportTarget.API_ENDPOINT, createdAtEpochMillis = 1L, updatedAtEpochMillis = 1L,
                ),
                entry = null,
                settings = ExportSettings(),
                recentDays = emptyList(),
                selected = false,
                hasScheduleAccess = false,
                onTryFree = {},
                onToggle = {},
                onOpen = {},
                managedBy = managedBy,
            )
        }
    }

    @Test
    fun aClinicsAutomationNeedsNoSubscription() {
        render(managedBy = "Example Clinic")
        compose.onAllNodesWithText("Managed by Example Clinic").assertCountEquals(1)
        compose.onAllNodesWithText("Automatic notes need a subscription").assertCountEquals(0)
        compose.onAllNodesWithText("Try free").assertCountEquals(0)
    }

    @Test
    fun thePatientsOwnAutomationStillDoes() {
        render(managedBy = null)
        compose.onAllNodesWithText("Automatic notes need a subscription").assertCountEquals(1)
        compose.onAllNodesWithText("Try free").assertCountEquals(1)
    }
}
