package com.healthmd.presentation.archive

import android.content.Intent
import android.os.ParcelFileDescriptor
import android.os.Process
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.BuildConfig
import com.healthmd.R
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.presentation.MainActivity
import com.healthmd.sharedsetup.SharedSetupInstrumentationEntryPoint
import com.healthmd.testing.TestMode
import dagger.hilt.android.EntryPointAccessors
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.time.LocalDate
import java.time.ZoneOffset

@RunWith(AndroidJUnit4::class)
class ArchiveEndpointAttentionScreenTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test
    fun showsNativeFailureStreakAndComparesInHermes() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        assertTrue(BuildConfig.TEST_MODE_AVAILABLE && BuildConfig.ARCHIVE_ENDPOINT_ATTENTION_SHADOW)
        assertEquals("com.healthmd.android.e2e", context.packageName)
        assertEquals("fdroid", BuildConfig.FLAVOR)
        assertEquals("en", context.resources.configuration.locales[0].language)
        assertTrue(outcomes().isEmpty())

        val history = EntryPointAccessors.fromApplication(
            context, SharedSetupInstrumentationEntryPoint::class.java,
        ).exportHistoryRepository()
        val runs = listOf(run(101, 500), run(102, null), run(103, 503), run(104, 503))
        runBlocking {
            withTimeout(10_000) { assertTrue(history.getAllEntries().first().isEmpty()) }
        }
        try {
            runBlocking {
                withTimeout(10_000) { runs.forEach { history.insertEntry(it) } }
            }
            val intent = Intent(context, MainActivity::class.java).apply {
                putExtra(TestMode.EXTRA_ENABLED, true)
                putExtra(TestMode.KEY_HAS_COMPLETED_ONBOARDING, true)
                putExtra(TestMode.KEY_HEALTH_AUTHORIZED, true)
            }
            ActivityScenario.launch<MainActivity>(intent).use {
                assertTrue(TestMode.isActive && TestMode.healthAuthorized)
                compose.waitUntil(15_000) { outcomes().isNotEmpty() }
                compose.onNodeWithContentDescription("Health.md").assertIsDisplayed().performClick()

                val title = context.getString(R.string.attention_title)
                compose.waitUntil(10_000) { compose.onAllNodesWithText(title).fetchSemanticsNodes().size == 1 }
                compose.onNodeWithText(title).assertIsDisplayed()
                compose.onNodeWithText(context.getString(R.string.attention_endpoint_title)).assertIsDisplayed()
                val message = context.resources.getQuantityString(
                    R.plurals.attention_endpoint_status, 2, context.getString(R.string.attention_host_api), "503", "two",
                )
                compose.onNodeWithText(message).assertIsDisplayed()
                val comparisons = outcomes()
                assertTrue(comparisons.isNotEmpty())
                assertTrue("Every Archive comparison must match", comparisons.all { it == "matched" })
            }
        } finally {
            runBlocking {
                withTimeout(10_000) {
                    runs.forEach { history.deleteEntry(it.id) }
                    assertTrue(history.getAllEntries().first().isEmpty())
                }
            }
        }
    }

    private fun run(id: Long, status: Int?): ExportHistoryEntry {
        val day = LocalDate.of(2026, 1, 1)
        val error = status?.let { FailedDateDetail(day, ExportFailureReason.API_REJECTED, "HTTP $it") }
        return ExportHistoryEntry(
            id = id,
            timestamp = day.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() + id,
            source = ExportSource.MANUAL,
            dateRangeStart = day,
            dateRangeEnd = day,
            successCount = if (error == null) 1 else 0,
            totalCount = 1,
            failureReason = error?.reason,
            failedDateDetails = listOfNotNull(error),
            target = ExportTarget.API_ENDPOINT,
        )
    }

    private fun outcomes(): List<String> {
        val pipe = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(
            "logcat --pid=${Process.myPid()} -d -v raw -s ArchiveEndpointAttention:D",
        )
        return ParcelFileDescriptor.AutoCloseInputStream(pipe).bufferedReader().use { stream ->
            stream.readLines().filter { it in setOf("matched", "mismatch", "unavailable") }
        }
    }
}
