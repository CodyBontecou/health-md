package com.healthmd.presentation.schedule

import android.app.Application
import android.content.Context
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ApplicationProvider
import com.healthmd.R
import com.healthmd.data.export.InMemorySavedEndpointPersistence
import com.healthmd.data.export.SavedAPIEndpointResult
import com.healthmd.data.export.SavedAPIEndpointStore
import com.healthmd.data.export.TokenChange
import com.healthmd.data.settings.EndpointBindingOps
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.data.settings.SavedAPIEndpointCoordinator
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.SavedAPIEndpoint
import com.healthmd.presentation.common.ConfigurationProtectionUi
import com.healthmd.presentation.common.LocalConfigurationProtection
import com.healthmd.presentation.endpoints.APIEndpointsViewModel
import com.healthmd.presentation.endpoints.EndpointTestTags
import com.healthmd.presentation.export.ExportProfileEditorDraft
import com.healthmd.presentation.settings.HeadRequestConnectionTester
import com.healthmd.presentation.theme.HealthMdTheme
import com.healthmd.testing.createHostComposeRule
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** #1114: an automation's Output page picks, adds, edits and deletes saved API endpoints (iOS `GlassOutputScreen`). */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w400dp-h2400dp", application = Application::class)
class ProfileOutputPageEndpointTest {
    @get:Rule val compose = createHostComposeRule()
    private val context = ApplicationProvider.getApplicationContext<Context>()

    private val homeUrl = "https://home.example.com/health"
    private val labUrl = "https://lab.example.com/in"
    private val store = SavedAPIEndpointStore(InMemorySavedEndpointPersistence())
    private val home = add("Home", homeUrl, "home-token")
    private val lab = add("Lab", labUrl, "lab-token")
    private val viewModel = APIEndpointsViewModel(
        coordinator = SavedAPIEndpointCoordinator(store, NoBindings),
        store = store,
        profileRepository = mockk<ExportProfileRepository> { every { profiles } returns flowOf(emptyList()) },
        tester = HeadRequestConnectionTester(),
    )

    private val saves = mutableListOf<ExportProfileEditorDraft>()
    private var saved = draft(homeUrl)

    private fun add(name: String, url: String, token: String): SavedAPIEndpoint = runBlocking {
        (store.save(null, name, url, TokenChange.Set(token)) as SavedAPIEndpointResult.Saved).endpoint
    }

    private fun draft(url: String) = ExportProfileEditorDraft(
        name = "Evening", target = ExportTarget.API_ENDPOINT, apiEndpointUrl = url, settings = ExportSettings(),
    )

    private fun setPage(
        initial: ExportProfileEditorDraft = saved,
        protection: ConfigurationProtectionUi = ConfigurationProtectionUi(),
        clinicEndpointUrl: String? = null,
    ) {
        saved = initial
        compose.setContent {
            CompositionLocalProvider(LocalConfigurationProtection provides protection) {
                HealthMdTheme {
                    ProfileOutputPage(
                        key = "profile/output",
                        stored = initial,
                        onSave = { change -> saved = change(saved).also(saves::add) },
                        overlap = { emptyList() },
                        onBack = {},
                        clinicEndpointUrl = clinicEndpointUrl,
                        endpointsViewModel = viewModel,
                    )
                }
            }
        }
    }

    private fun row(name: String) = compose.onNode(hasTestTag(EndpointTestTags.ROW) and hasText(name))
    private fun edit(name: String) =
        compose.onNodeWithContentDescription(context.getString(R.string.endpoint_edit_named, name))

    /** Lets the page see the change, then waits out its autosave delay. */
    private fun settle() {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(5_000)
        compose.waitForIdle()
    }

    /** The Authorization a request to the automation's endpoint carries: the one of the saved endpoint at its URL. */
    private fun tokenAtExport(): String? = runBlocking { store.byUrl(saved.apiEndpointUrl)?.let { store.authorization(it.id) } }

    @Test
    fun choosingASavedEndpointBindsItAndItsToken() {
        setPage()
        row("Home").performScrollTo().assertIsSelected()
        compose.onNodeWithText("home.example.com/health").assertIsDisplayed()
        assertEquals("Bearer home-token", tokenAtExport())

        row("Lab").performClick()
        settle()

        row("Lab").assertIsSelected()
        row("Home").assertIsNotSelected()
        assertEquals(labUrl, saved.apiEndpointUrl)
        assertEquals("Bearer lab-token", tokenAtExport())
    }

    @Test
    fun theProfilesUrlIsMatchedNormalized() {
        setPage(draft(" https://home.example.com/a/../health "))

        row("Home").performScrollTo().assertIsSelected()
    }

    @Test
    fun aNewEndpointBecomesTheAutomationsDestination() {
        setPage()
        compose.onNodeWithTag(EndpointTestTags.NEW).performScrollTo().performClick()
        compose.onNodeWithTag(EndpointTestTags.NAME).performTextReplacement("Archive")
        compose.onNodeWithTag(EndpointTestTags.URL).performTextReplacement("https://archive.example.com/days")
        compose.onNodeWithTag(EndpointTestTags.TOKEN).performTextReplacement("archive-token")
        compose.onNodeWithTag(EndpointTestTags.SAVE).performScrollTo().performClick()
        settle()

        row("Archive").assertIsSelected()
        assertEquals("https://archive.example.com/days", saved.apiEndpointUrl)
        assertEquals("Bearer archive-token", tokenAtExport())
    }

    @Test
    fun editingAnotherEndpointSelectsItAndKeepsItsToken() {
        setPage()
        edit("Lab").performScrollTo().performClick()
        compose.onNodeWithTag(EndpointTestTags.URL).performTextReplacement("https://lab.example.com/v2")
        compose.onNodeWithTag(EndpointTestTags.SAVE).performScrollTo().performClick()
        settle()

        row("Lab").assertIsSelected()
        assertEquals("https://lab.example.com/v2", saved.apiEndpointUrl)
        assertEquals("Bearer lab-token", tokenAtExport())
    }

    @Test
    fun deletingTheSelectedEndpointLeavesTheAutomationNotConfigured() {
        setPage()
        edit("Home").performScrollTo().performClick()
        compose.onNodeWithTag(EndpointTestTags.DELETE).performScrollTo().performClick()
        compose.onNodeWithText(context.getString(R.string.endpoint_delete_title, "Home")).assertIsDisplayed()
        compose.onAllNodesWithText(context.getString(R.string.endpoint_sheet_delete)).let { it[it.fetchSemanticsNodes().size - 1] }.performClick()
        settle()

        compose.onNodeWithText(context.getString(R.string.endpoint_not_configured)).performScrollTo().assertIsDisplayed()
        compose.onAllNodesWithTag(EndpointTestTags.ROW).assertCountEquals(1)
        row("Lab").assertIsNotSelected()
        // The coordinator unbound the stored profile; the page never writes the deleted URL back.
        assertEquals(emptyList<ExportProfileEditorDraft>(), saves)
        assertNull(runBlocking { store.byUrl(homeUrl) })

        row("Lab").performClick()
        settle()
        assertEquals(labUrl, saved.apiEndpointUrl)
    }

    @Test
    fun deletingAnotherEndpointKeepsTheSelection() {
        setPage()
        edit("Lab").performScrollTo().performClick()
        compose.runOnIdle { viewModel.delete() }
        settle()

        row("Home").assertIsSelected()
        compose.onNodeWithText(context.getString(R.string.endpoint_not_configured)).assertDoesNotExist()
        assertEquals(homeUrl, saved.apiEndpointUrl)
    }

    @Test
    fun resetAfterEditingTheEndpointKeepsItsNewUrl() {
        setPage()
        // An invalid file name keeps the page unsaved, so Reset starts from the last saved value.
        compose.onNodeWithText(ExportSettings.DEFAULT_FILENAME_FORMAT).performScrollTo().performTextReplacement("../x")
        edit("Home").performScrollTo().performClick()
        compose.onNodeWithTag(EndpointTestTags.URL).performTextReplacement("https://home.example.com/v2")
        compose.onNodeWithTag(EndpointTestTags.SAVE).performScrollTo().performClick()
        settle()

        compose.onNodeWithTag(AutomationOutputTags.RESET_CONFIGURATION).performScrollTo().performClick()
        compose.onNodeWithTag(AutomationOutputTags.RESET_CONFIGURATION_CONFIRM).performClick()
        settle()

        assertEquals("https://home.example.com/v2", saved.apiEndpointUrl)
        assertEquals("Bearer home-token", tokenAtExport())
    }

    @Test
    fun anUnsavedUrlIsShownAsTheCurrentEndpointAndKept() {
        setPage(draft("https://old.example.com/ingest?key=secret"))

        compose.onNodeWithText(context.getString(R.string.endpoint_unsaved)).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("old.example.com/ingest").assertIsDisplayed()
        row("Home").assertIsNotSelected()
        settle()
        assertEquals("https://old.example.com/ingest?key=secret", saved.apiEndpointUrl)
        assertEquals(0, saves.size)
    }

    @Test
    fun lockConfigurationBlocksSelectingAddingAndEditing() {
        var blocked = 0
        setPage(protection = ConfigurationProtectionUi(enabled = true, onBlockedChange = { blocked++ }))

        row("Lab").performScrollTo().performClick()
        edit("Home").performClick()
        compose.onNodeWithTag(EndpointTestTags.NEW).performClick()
        settle()

        assertEquals(3, blocked)
        assertEquals(0, saves.size)
        assertNull(viewModel.sheet.value)
        row("Home").assertIsSelected()
    }

    @Test
    fun theClinicsEndpointHasNoEditButton() {
        setPage(clinicEndpointUrl = homeUrl)

        row("Home").performScrollTo().assertIsSelected()
        edit("Home").assertDoesNotExist()
        edit("Lab").assertIsDisplayed()
    }

    private object NoBindings : EndpointBindingOps {
        override suspend fun profiles() = emptyList<ExportProfile>()
        override suspend fun activeProfileId(): String? = null
        override suspend fun liveEndpointUrl() = ""
        override suspend fun setLiveEndpointUrl(url: String) = Unit
        override suspend fun bindActive(url: String) = Unit
        override suspend fun flushActive() = Unit
        override suspend fun rebindInactive(profile: ExportProfile, newUrl: String) = true
        override suspend fun unbind(profileId: String) = Unit
    }
}
