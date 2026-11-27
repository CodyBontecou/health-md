package com.healthmd.presentation.archive

import com.healthmd.domain.model.ExportHistoryEntry
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Native-parsed statuses for the contiguous failed runs, newest first. */
internal class ArchiveEndpointFailureStreak private constructor(
    private val statuses: List<Int?>,
    private val hasTrailingRun: Boolean,
) {
    val failureCount: Int get() = statuses.size
    val repeatedHttpStatus: Int? = repeatedStatus(statuses)

    fun comparison(): Comparison? {
        if (failureCount > MAX_RUNS) return null
        val runs = statuses.map { run(failed = true, httpStatus = it) }.toMutableList()
        if (hasTrailingRun && failureCount < MAX_RUNS) runs += run(failed = false, httpStatus = null)
        return Comparison(
            request = buildJsonObject {
                put("version", 1)
                put("runs", JsonArray(runs))
            }.toString(),
            expected = buildJsonObject {
                put("failureCount", failureCount)
                put("repeatedHttpStatus", repeatedHttpStatus?.let(::JsonPrimitive) ?: JsonNull)
            },
        )
    }

    private fun run(failed: Boolean, httpStatus: Int?) = buildJsonObject {
        put("failed", failed)
        put("httpStatus", httpStatus?.let(::JsonPrimitive) ?: JsonNull)
    }

    data class Comparison(val request: String, val expected: JsonObject) {
        fun matchesReply(reply: String): Boolean {
            val envelope = Json.parseToJsonElement(reply) as? JsonObject ?: return false
            return envelope["ok"] == JsonPrimitive(true) && envelope["result"] == expected
        }
    }

    companion object {
        private const val MAX_RUNS = 256
        private val statusPattern = Regex("""HTTP (\d{3})""")

        fun fromRuns(runsNewestFirst: List<ExportHistoryEntry>): ArchiveEndpointFailureStreak {
            val statuses = runsNewestFirst.takeWhile(::isFailedRun).map { run ->
                run.failedDateDetails.firstNotNullOfOrNull { httpStatus(it.errorDetails) }
            }
            return ArchiveEndpointFailureStreak(statuses, statuses.size < runsNewestFirst.size)
        }

        fun httpStatus(text: String?): Int? =
            text?.let(statusPattern::find)?.groupValues?.get(1)?.toIntOrNull()

        fun isFailedRun(entry: ExportHistoryEntry): Boolean =
            entry.isFailure || (entry.successCount == 0 && entry.failureReason != null)

        fun repeatedStatus(statuses: List<Int?>): Int? =
            statuses.firstOrNull()?.takeIf { first -> statuses.all { it == first } }
    }
}
