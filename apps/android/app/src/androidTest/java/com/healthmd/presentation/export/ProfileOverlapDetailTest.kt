package com.healthmd.presentation.export

import android.content.Context
import android.content.Intent
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.SystemClock
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.BuildConfig
import com.healthmd.R
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.presentation.MainActivity
import com.healthmd.presentation.navigation.NavDestination
import com.healthmd.presentation.navigation.SubRoutes
import com.healthmd.rawexport.ExportMode
import com.healthmd.sharedsetup.SharedSetupInstrumentationEntryPoint
import com.healthmd.testing.TestMode
import dagger.hilt.android.EntryPointAccessors
import java.time.ZoneId
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProfileOverlapDetailTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test fun savedProfileWarningMatchesHermesWithoutChangingProfiles() =
        withSyntheticProfiles(SubRoutes.EXPORT_PROFILES) { context, repository, seeded ->
            val subject = seeded[0]
            val peer = seeded[1]
            val warning = context.getString(R.string.m3_profiles_overlap_body, peer.name)
            awaitText(subject.name)
            val before = outcomes()
            compose.onNodeWithText(subject.name).performScrollTo().performClick()
            awaitText(warning)
            compose.onNodeWithText(warning).performScrollTo().assertIsDisplayed()
            awaitMatchAfter(before)

            val draftWarning = context.getString(R.string.m3_profiles_editor_overlap, peer.name)
            val draftTag = "ProfileOverlapDraftShadow"
            val beforeEditor = outcomes(draftTag)
            compose.onNodeWithText(context.getString(R.string.automations_edit)).assertIsDisplayed().performClick()
            awaitText(draftWarning)
            compose.onNodeWithText(draftWarning).performScrollTo().assertIsDisplayed()
            awaitMatchAfter(beforeEditor, draftTag)
            val originalFilename = "synthetic-{year}"
            val separateFilename = "separate-{year}"
            val beforeSeparate = outcomes(draftTag)
            compose.onNode(hasSetTextAction() and hasText(originalFilename))
                .performScrollTo().performTextReplacement(separateFilename)
            compose.onNodeWithText(draftWarning).assertDoesNotExist()
            awaitMatchAfter(beforeSeparate, draftTag)
            val beforeRestore = outcomes(draftTag)
            compose.onNode(hasSetTextAction() and hasText(separateFilename))
                .performTextReplacement(originalFilename)
            awaitText(draftWarning)
            awaitMatchAfter(beforeRestore, draftTag)
            compose.onNodeWithText(context.getString(R.string.cancel)).assertIsDisplayed().performClick()
            compose.onNodeWithText(context.getString(R.string.m3_profiles_editor_edit_title)).assertDoesNotExist()
            // Identical content in a newly presented editor still needs a fresh comparison.
            val beforeReopen = outcomes(draftTag)
            compose.onNodeWithText(subject.name).performScrollTo().performClick()
            compose.onNodeWithText(context.getString(R.string.automations_edit)).assertIsDisplayed().performClick()
            awaitText(draftWarning)
            compose.onNodeWithText(draftWarning).performScrollTo().assertIsDisplayed()
            awaitMatchAfter(beforeReopen, draftTag)
            compose.onNodeWithText(context.getString(R.string.cancel)).assertIsDisplayed().performClick()
            runBlocking {
                withTimeout(10_000) {
                    for (profile in seeded) {
                        val stored = requireNotNull(repository.profileById(profile.id))
                        assertEquals(profile.settingsSnapshotJson, stored.settingsSnapshotJson)
                        assertEquals(profile.folderUri, stored.folderUri)
                    }
                }
            }
        }

    @Test fun automationOutputWarningMatchesHermesAndOnlyValidChangesAutosave() =
        withSyntheticProfiles(NavDestination.AUTOMATIONS.route) { context, repository, seeded ->
            val subject = seeded[0]
            val peer = seeded[1]
            val draftTag = "ProfileOverlapDraftShadow"
            val warning = context.getString(R.string.m3_profiles_editor_overlap, peer.name)
            val outputRow = context.getString(R.string.automation_row_output)
            val filenameLabel = context.getString(R.string.m3_profiles_editor_filename_template)
            val back = context.getString(R.string.back)
            val initialFilename = "synthetic-{year}"
            val separateFilename = "autosaved-{year}"
            fun openOutput() {
                awaitText(outputRow)
                compose.onNodeWithText(outputRow).performScrollTo().performClick()
                awaitText(filenameLabel)
            }
            fun replaceFilename(from: String, to: String) {
                compose.onNode(hasSetTextAction() and hasText(from))
                    .performScrollTo().performTextReplacement(to)
            }
            fun stored(profile: ExportProfile): ExportProfile =
                runBlocking { withTimeout(10_000) { requireNotNull(repository.profileById(profile.id)) } }
            fun savedFilename() = AndroidExportSettingsSnapshotCodec.decode(stored(subject).settingsSnapshotJson).filenameFormat

            awaitText(subject.name)
            compose.onNodeWithText(subject.name).performScrollTo().performClick()
            val beforeOpen = outcomes(draftTag)
            openOutput()
            awaitText(warning)
            compose.onNodeWithText(warning).performScrollTo().assertIsDisplayed()
            awaitMatchAfter(beforeOpen, draftTag)

            val beforeSave = outcomes(draftTag)
            replaceFilename(initialFilename, separateFilename)
            compose.onNodeWithText(warning).assertDoesNotExist()
            awaitMatchAfter(beforeSave, draftTag)
            compose.waitUntil(timeoutMillis = 15_000) { savedFilename() == separateFilename }

            val beforeInvalid = outcomes(draftTag)
            replaceFilename(separateFilename, "")
            awaitText(context.getString(R.string.automation_output_path_invalid))
            awaitMatchAfter(beforeInvalid, draftTag)
            compose.onNodeWithContentDescription(back).assertIsDisplayed().performClick()
            val discard = context.getString(R.string.profile_page_discard)
            awaitText(discard)
            compose.onNodeWithText(discard).assertIsDisplayed().performClick()
            compose.onNodeWithText(filenameLabel).assertDoesNotExist()
            assertEquals(separateFilename, savedFilename())

            val beforeReopen = outcomes(draftTag)
            openOutput()
            compose.onNode(hasSetTextAction() and hasText(separateFilename)).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(warning).assertDoesNotExist()
            awaitMatchAfter(beforeReopen, draftTag)

            val beforeRestore = outcomes(draftTag)
            replaceFilename(separateFilename, initialFilename)
            awaitText(warning)
            compose.onNodeWithText(warning).performScrollTo().assertIsDisplayed()
            awaitMatchAfter(beforeRestore, draftTag)
            compose.waitUntil(timeoutMillis = 15_000) { savedFilename() == initialFilename }
            assertEquals(subject.folderUri, stored(subject).folderUri)
            for (other in seeded.drop(1)) {
                assertEquals(other.settingsSnapshotJson, stored(other).settingsSnapshotJson)
                assertEquals(other.folderUri, stored(other).folderUri)
            }
        }

    private fun withSyntheticProfiles(
        route: String,
        block: (Context, ExportProfileRepository, List<ExportProfile>) -> Unit,
    ) {
        assumeTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.PROFILE_OVERLAP_SHADOW)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        assertEquals("com.healthmd.android.e2e", context.packageName)
        assertEquals("fdroid", BuildConfig.FLAVOR)
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(TestMode.EXTRA_ENABLED, true)
            putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
            putExtra(TestMode.KEY_HEALTH_AUTHORIZED, false)
            putExtra(MainActivity.EXTRA_START_ROUTE, route)
        }
        ActivityScenario.launch<MainActivity>(intent).use {
            assertTrue(TestMode.isActive)
            assertFalse(TestMode.healthAuthorized)
            val access = EntryPointAccessors.fromApplication(context, SharedSetupInstrumentationEntryPoint::class.java)
            val repository = access.exportProfileRepository()
            val snapshot = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                AndroidExportSettingsSnapshot.capture(
                    ExportSettings(
                        exportMode = ExportMode.COMPATIBILITY,
                        exportFormats = setOf(ExportFormat.MARKDOWN),
                        filenameFormat = "synthetic-{year}",
                    ),
                    pin = null,
                    zone = ZoneId.of("UTC"),
                ),
            )
            val seeded = mutableListOf<ExportProfile>()
            val root = "content://com.android.externalstorage.documents/tree/primary%3ASyntheticOverlap"
            try {
                runBlocking {
                    withTimeout(10_000) {
                        access.settingsRepository().setPreventAccidentalChanges(false)
                        for ((name, folder) in listOf(
                            "Profile overlap subject" to root,
                            "Profile overlap peer" to root,
                            "Profile overlap separate" to "${root}Separate",
                        )) {
                            seeded += repository.add(
                                name = name,
                                settingsSnapshotJson = snapshot,
                                target = ExportTarget.DEVICE_FOLDER,
                                folderUri = folder,
                            )
                        }
                    }
                }
                block(context, repository, seeded)
            } finally {
                runBlocking { withTimeout(10_000) { seeded.asReversed().forEach { repository.delete(it.id) } } }
            }
        }
    }

    private fun awaitText(text: String) {
        compose.waitUntil(timeoutMillis = 15_000) {
            compose.onAllNodesWithText(text).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        }
    }

    private fun awaitMatchAfter(before: List<String>, tag: String = "ProfileOverlapShadow") {
        val deadline = SystemClock.elapsedRealtime() + 65_000
        var following: List<String>
        do {
            following = outcomes(tag).drop(before.size)
            if (following.isNotEmpty()) break
            SystemClock.sleep(200)
        } while (SystemClock.elapsedRealtime() < deadline)
        assertEquals(listOf("matched"), following)
    }

    private fun outcomes(tag: String = "ProfileOverlapShadow"): List<String> {
        val descriptor = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(
            "logcat --pid=${Process.myPid()} -d -v raw -s $tag:D",
        )
        return ParcelFileDescriptor.AutoCloseInputStream(descriptor).bufferedReader().useLines { lines ->
            lines.filter { it in setOf("matched", "mismatch", "rejected", "unavailable") }.toList()
        }
    }
}
