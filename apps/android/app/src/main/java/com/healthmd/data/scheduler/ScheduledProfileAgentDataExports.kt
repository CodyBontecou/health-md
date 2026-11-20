package com.healthmd.data.scheduler

import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import java.time.LocalDate

/** Native Agent Data destination for an already admitted scheduled occurrence. */
fun interface ScheduledProfileAgentDataExports {
    suspend fun exportDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        onProgress: (Int, Int, String) -> Unit,
    ): ExportResult
}
