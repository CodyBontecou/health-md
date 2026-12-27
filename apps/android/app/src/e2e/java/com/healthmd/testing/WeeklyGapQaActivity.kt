package com.healthmd.testing

import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.repository.ExportHistoryRepository
import com.healthmd.presentation.MainActivity
import com.healthmd.presentation.archive.WeeklyGapReminder
import dagger.hilt.android.AndroidEntryPoint
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * E2E-only driver for the weekly Archive gap reminder (`healthmd-qa://weekly-gap?op=...`), since
 * Argent can neither pass intent extras nor read WorkManager:
 *
 * - `seed-gaps` replaces the history with one run over the seven days before today that failed on
 *   days 6, 4 and 3 ago (so the oldest-to-newest gap range is 4 days).
 * - `seed-filled` replaces it with a run that wrote all seven days (no gaps).
 * - `status` prints whether the `weekly-gap-reminder` unique work is queued and when it fires.
 * - `tap` starts MainActivity with the extra the notification's tap carries.
 */
@AndroidEntryPoint
class WeeklyGapQaActivity : ComponentActivity() {
    @Inject lateinit var history: ExportHistoryRepository

    private lateinit var column: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 96, 48, 48)
        }
        setContentView(column)
        column.addView(Button(this).apply {
            text = "Done"
            setOnClickListener { finish() }
        })
        line("Weekly gap QA")
        val op = intent?.data?.getQueryParameter("op")
        lifecycleScope.launch {
            try {
                when (op) {
                    "seed-gaps" -> seed(failedDaysAgo = listOf(6L, 4L, 3L))
                    "seed-filled" -> seed(failedDaysAgo = emptyList())
                    "status" -> status()
                    "tap" -> {
                        startActivity(
                            Intent(this@WeeklyGapQaActivity, MainActivity::class.java)
                                .putExtra(MainActivity.EXTRA_WEEKLY_GAP_BACKFILL, true)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
                        )
                        finish()
                    }
                    else -> line("error: unknown op $op")
                }
            } catch (e: Exception) {
                line("error: ${e.javaClass.simpleName}")
            }
        }
    }

    private suspend fun seed(failedDaysAgo: List<Long>) {
        val today = LocalDate.now()
        history.clearAll()
        history.insertEntry(
            ExportHistoryEntry(
                timestamp = System.currentTimeMillis(),
                source = ExportSource.MANUAL,
                dateRangeStart = today.minusDays(7),
                dateRangeEnd = today.minusDays(1),
                successCount = 7 - failedDaysAgo.size,
                totalCount = 7,
                failedDateDetails = failedDaysAgo.map {
                    FailedDateDetail(today.minusDays(it), ExportFailureReason.FILE_WRITE_ERROR)
                },
                fileCount = 7 - failedDaysAgo.size,
            ),
        )
        line("seeded: gaps=${failedDaysAgo.size}")
    }

    private suspend fun status() {
        val infos = withContext(Dispatchers.IO) {
            WorkManager.getInstance(this@WeeklyGapQaActivity)
                .getWorkInfosForUniqueWork(WeeklyGapReminder.WORK_NAME).get()
        }
        val queued = infos.filter { it.state == WorkInfo.State.ENQUEUED }
        line("reminder queued: ${queued.isNotEmpty()}")
        queued.firstOrNull()?.let { info ->
            val at = Instant.ofEpochMilli(info.nextScheduleTimeMillis).atZone(ZoneId.systemDefault())
            line("fires: ${at.dayOfWeek} ${at.hour}:${"%02d".format(at.minute)}")
        }
    }

    private fun line(text: String) {
        column.addView(TextView(this).apply { this.text = text; textSize = 18f })
    }
}
