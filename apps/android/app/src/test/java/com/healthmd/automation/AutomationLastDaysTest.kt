package com.healthmd.automation

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Handler
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.export.FakeBillingRepository
import io.mockk.coEvery
import io.mockk.mockk
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** EXPORT_LAST_DAYS and INCLUDE_TODAY, mirroring iOS `ExportLastNDaysIntentTests`. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AutomationLastDaysTest {
    private val today = LocalDate.of(2026, 3, 9)

    @Test
    fun `include today shifts the same number of days`() {
        for (days in listOf(1, 7, 365)) {
            val past = automationLastDays(days, includeToday = false, today)
            val through = automationLastDays(days, includeToday = true, today)
            assertThat(past.last()).isEqualTo(today.minusDays(1))
            assertThat(through.last()).isEqualTo(today)
            assertThat(past).hasSize(days)
            assertThat(through).isEqualTo(past.map { it.plusDays(1) })
        }
        assertThat(automationLastDays(1, includeToday = true, today)).containsExactly(today)
        assertThat(automationLastDays(0, includeToday = true, today)).containsExactly(today)
        assertThat(automationLastDays(1_000, includeToday = true, today)).hasSize(365)
    }

    @Test
    fun `receiver keeps the day count, profile and API delivery with the extra absent, false and true`() {
        for (extra in listOf(null, false, true)) {
            val before = LocalDate.now()
            val run = broadcast(days = 7, includeToday = extra)
            // Tolerates a midnight between the two reads.
            val end = if (extra == true) 0L else 1L
            val expected = setOf(before, LocalDate.now()).map { day -> (6L downTo 0L).map { day.minusDays(it + end) } }
            assertThat(expected).contains(run.dates)
            assertThat(run.endpoint).isEqualTo(ENDPOINT)
            assertThat(run.message).isEqualTo("7/7 days exported")
        }
    }

    private class Run(val dates: List<LocalDate>, val endpoint: String, val message: String?)

    private fun broadcast(days: Int, includeToday: Boolean?): Run {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val profile = apiProfile()
        lateinit var dates: List<LocalDate>
        lateinit var endpoint: String
        val receiver = AutomationReceiver().apply {
            // The Hilt base class skips injection once this is set, so the mocks below stay.
            javaClass.superclass.getDeclaredField("injected").apply { isAccessible = true }.setBoolean(this, true)
            healthRepository = mockk<HealthRepository>(relaxed = true).also { coEvery { it.hasPermissions() } returns true }
            settingsRepository = mockk<SettingsRepository>(relaxed = true).also {
                coEvery { it.getExportSettings() } returns ExportSettings()
            }
            exportProfileRepository = mockk<ExportProfileRepository>(relaxed = true).also {
                coEvery { it.hasOpaqueProfiles() } returns false
                coEvery { it.getProfiles() } returns listOf(profile)
                coEvery { it.isSharedSetupV2Blocked(any()) } returns false
            }
            apiEndpointExportRunner = mockk<APIEndpointExportRunner>().also {
                coEvery { it.exportDates(any(), any(), any(), any(), any(), any(), any()) } answers {
                    dates = firstArg()
                    endpoint = secondArg<ExportSettings>().apiEndpointUrl
                    ExportResult(dates.size, dates.size, target = ExportTarget.API_ENDPOINT)
                }
            }
            exportHistoryRepository = mockk(relaxed = true)
            entitlementRepository = FakeBillingRepository(initialUnlocked = true)
            distributionPolicy = DistributionPolicy.play()
        }
        val intent = Intent(AutomationReceiver.ACTION_EXPORT_LAST_DAYS).setPackage(context.packageName)
            .putExtra(AutomationReceiver.EXTRA_DAYS, days)
            .putExtra(AutomationReceiver.EXTRA_PROFILE, "morning api")
        includeToday?.let { intent.putExtra("com.healthmd.android.extra.INCLUDE_TODAY", it) }

        var finished = false
        var message: String? = null
        val caller = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                message = resultData
                finished = true
            }
        }
        context.registerReceiver(receiver, IntentFilter(intent.action), Context.RECEIVER_NOT_EXPORTED)
        try {
            context.sendOrderedBroadcast(intent, null, caller, Handler(Looper.getMainLooper()), 0, null, null)
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
            while (!finished && System.nanoTime() < deadline) {
                shadowOf(Looper.getMainLooper()).idle()
                Thread.sleep(10)
            }
            assertThat(finished).isTrue()
        } finally {
            context.unregisterReceiver(receiver)
        }
        return Run(dates, endpoint, message)
    }

    private fun apiProfile(): ExportProfile {
        val settings = ExportSettings(exportTarget = ExportTarget.API_ENDPOINT, apiEndpointUrl = ENDPOINT)
        return ExportProfile(
            id = "api", name = "Morning API", target = ExportTarget.API_ENDPOINT, apiEndpointUrl = ENDPOINT,
            settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                AndroidExportSettingsSnapshot.capture(settings, null, ZoneId.of("UTC")),
            ),
            createdAtEpochMillis = 1L, updatedAtEpochMillis = 1L,
        )
    }

    private companion object {
        const val ENDPOINT = "https://example.test/health"
    }
}
