package com.healthmd.presentation.onboarding

import android.app.Application
import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import com.healthmd.R
import com.healthmd.data.drive.GoogleDriveErrorId
import com.healthmd.domain.repository.PurchaseOffer
import com.healthmd.domain.repository.PurchasePlan
import com.healthmd.presentation.theme.HealthMdTheme
import com.healthmd.testing.createHostComposeRule
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** #1172: Make it daily offers the missing destination before anything can be bought or enabled. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w400dp-h1600dp", application = Application::class)
class DailyStepDestinationTest {
    @get:Rule val compose = createHostComposeRule()
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val actions = mutableListOf<String>()

    private var missing by mutableStateOf<MissingDestination?>(null)
    private var offer by mutableStateOf(DailyOffer.TRIAL)
    private var choice by mutableStateOf(DailyChoice.TRIAL)
    private var folderAccessFailed by mutableStateOf(false)
    private var driveError by mutableStateOf<GoogleDriveErrorId?>(null)
    private var healthConnected by mutableStateOf(true)

    private fun setStep() = compose.setContent {
        HealthMdTheme {
            DailyStep(
                savedNoteCount = null,
                destinationLabel = if (missing == null) "Vault/health" else null,
                missingDestination = missing,
                folderAccessFailed = folderAccessFailed,
                driveConnecting = false,
                driveError = driveError,
                onSetDestination = { actions += it.name },
                healthConnected = healthConnected,
                healthActionError = null,
                onConnectHealth = { actions += "health" },
                onDismissHealthError = {},
                offer = offer,
                trialOffer = PurchaseOffer("y", "$29.99", PurchasePlan.YEARLY, hasSevenDayTrial = true),
                lifetimeOffer = PurchaseOffer("l", "$49.99", PurchasePlan.LIFETIME),
                choice = choice,
                onChoose = { choice = it },
                purchasesAvailable = true,
                isBusy = false,
                isRestoring = false,
                errorMessage = null,
                onStartTrial = { actions += "purchase" },
                onRestore = { actions += "restore" },
                onEnable = { actions += "enable" },
                onNotNow = { actions += "manual" },
            )
        }
    }

    private fun primary() = compose.onNodeWithTag(OnboardingTestTags.PRIMARY_ACTION)

    @Test
    fun eachMissingDestinationShowsItsOwnButtonAndNoPurchase() {
        setStep()
        val labels = mapOf(
            MissingDestination.FOLDER to R.string.onboarding_folder_choose,
            MissingDestination.API_ENDPOINT to R.string.onboarding_folder_api_add,
            MissingDestination.GOOGLE_DRIVE to R.string.google_drive_connect,
        )
        DailyOffer.entries.forEach { currentOffer ->
            offer = currentOffer
            labels.forEach { (destination, label) ->
                DailyChoice.entries.forEach { currentChoice ->
                    missing = destination
                    choice = currentChoice
                    actions.clear()
                    primary().assertTextEquals(context.getString(label)).performClick()
                    assertEquals(listOf(destination.name), actions)
                }
                compose.onNodeWithText(context.getString(R.string.onboarding_daily_choose_destination)).assertIsDisplayed()
            }
        }
    }

    @Test
    fun pricesRestoreAndNotNowStayWhileTheFolderIsMissing() {
        missing = MissingDestination.FOLDER
        setStep()
        compose.onNodeWithText("$29.99").assertIsDisplayed()
        compose.onNodeWithText("$49.99").assertIsDisplayed()
        compose.onNodeWithTag(OnboardingTestTags.RESTORE).assertIsEnabled().performClick()
        compose.onNodeWithTag(OnboardingTestTags.SECONDARY_ACTION).assertIsEnabled().performClick()
        assertEquals(listOf("restore", "manual"), actions)
    }

    @Test
    fun settingTheDestinationRestoresTheOfferAndNamesIt() {
        missing = MissingDestination.FOLDER
        setStep()
        missing = null
        compose.onNodeWithText("Vault/health", substring = true).assertIsDisplayed()
        compose.onNodeWithText(context.getString(R.string.onboarding_daily_choose_destination)).assertDoesNotExist()
        primary().assertTextEquals(context.getString(R.string.onboarding_daily_start_trial)).performClick()
        assertEquals(listOf("purchase"), actions)
    }

    @Test
    fun aFailedDestinationExplainsItself() {
        missing = MissingDestination.FOLDER
        folderAccessFailed = true
        setStep()
        compose.onNodeWithTag(OnboardingTestTags.FOLDER_ERROR).assertIsDisplayed()
        missing = MissingDestination.GOOGLE_DRIVE
        driveError = GoogleDriveErrorId.PERMISSION_DENIED
        compose.onNodeWithTag(OnboardingTestTags.DRIVE_ERROR).assertIsDisplayed()
        compose.onNodeWithTag(OnboardingTestTags.FOLDER_ERROR).assertDoesNotExist()
    }

    @Test
    fun missingHealthConnectInformsWithoutBlockingTheButton() {
        healthConnected = false
        setStep()
        compose.onNodeWithTag(OnboardingTestTags.DAILY_HEALTH_CONNECT).assertIsDisplayed().performClick()
        primary().assertIsEnabled().performClick()
        assertEquals(listOf("health", "purchase"), actions)
        healthConnected = true
        compose.onNodeWithTag(OnboardingTestTags.DAILY_HEALTH_ROW).assertDoesNotExist()
    }
}
