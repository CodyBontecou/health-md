package com.healthmd.domain.automationrun

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/**
 * `healthmd.automation_run` v1 (packages/contracts/proposals/automation-runs-v1): one health-free
 * row of an automation's Recent runs. Never holds health values, metric names, paths, URLs,
 * emails, tokens or server messages. [AutomationRunVectorsTest] reproduces every contract vector.
 */
data class AutomationRun(
    val runId: String,
    val automationId: String,
    val trigger: Trigger,
    val destination: Destination,
    /** RFC 3339 UTC, whole seconds, `Z`; sorts lexically. */
    val finishedAt: String,
    val outcome: Outcome,
    val sentDayCount: Int,
    val firstSentDate: String?,
    val lastSentDate: String?,
    val unsentDates: List<String>,
    val unsentDayCount: Int,
    val metricCount: Int,
) {
    val fix: Fix get() = outcome.fix

    enum class Trigger(val wire: String) { SCHEDULED("scheduled"), MANUAL("manual"), AUTOMATION_APP("automation_app") }

    enum class Destination(val wire: String) {
        MYSELF_MD("myself_md"),
        AGENT_DATA_GATEWAY("agent_data_gateway"),
        LOCAL_FOLDER("local_folder"),
        CONNECTED_MAC("connected_mac"),
        API_ENDPOINT("api_endpoint"),
        GOOGLE_DRIVE("google_drive"),
    }

    enum class Fix(val wire: String) { NONE("none"), RETRY("retry"), SIGN_IN("sign_in"), MANAGE_STORAGE("manage_storage"), ASK_GUARDIAN("ask_guardian"), OPEN_APPS_AND_STORAGE("open_apps_and_storage") }

    enum class Outcome(val wire: String, val fix: Fix) {
        SENT("sent", Fix.NONE),
        PARTIAL("partial", Fix.RETRY),
        STORAGE_FULL("storage_full", Fix.MANAGE_STORAGE),
        SIGNED_OUT("signed_out", Fix.SIGN_IN),
        /** A child whose guardian hasn't given verified consent (myself.md app API). */
        CONSENT_REQUIRED("consent_required", Fix.ASK_GUARDIAN),
        /** A history day older than the myself.md plan keeps; not sent later. */
        HISTORY_LIMIT("history_limit", Fix.OPEN_APPS_AND_STORAGE),
        FAILED("failed", Fix.RETRY),
        NOTHING_TO_SEND("nothing_to_send", Fix.NONE),
    }

    /** One artifact's result, in upload order. */
    enum class ArtifactResult(val wire: String) {
        ACCEPTED("accepted"),
        UNAUTHORIZED("unauthorized"),
        CONSENT_REQUIRED("consent_required"),
        QUOTA_EXCEEDED("quota_exceeded"),
        HISTORY_LIMIT("history_limit"),
        REJECTED("rejected"),
        FAILED("failed"),
        NOT_ATTEMPTED("not_attempted"),
    }

    data class Artifact(val ownerDate: String, val result: ArtifactResult)

    /** The fields derived from a run's artifacts. */
    data class Classification(
        val outcome: Outcome,
        val sentDayCount: Int,
        val firstSentDate: String?,
        val lastSentDate: String?,
        val unsentDates: List<String>,
        val unsentDayCount: Int,
    )

    companion object {
        /** The myself.md stops: each needs at least one unsent day and the myself_md destination. */
        val STOPPED_OUTCOMES: Set<Outcome> = setOf(Outcome.SIGNED_OUT, Outcome.CONSENT_REQUIRED, Outcome.STORAGE_FULL, Outcome.HISTORY_LIMIT)

        const val SCHEMA = "healthmd.automation_run"
        const val SCHEMA_VERSION = 1
        const val MAX_RUNS_PER_AUTOMATION = 20
        const val MAX_LISTED_UNSENT_DATES = 31

        private val ID = Regex("[A-Za-z0-9._:-]{1,64}")
        private val INSTANT = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
        private val DATE = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")
        private val INSTANT_FORMAT: DateTimeFormatter = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss'Z'")

        fun isValidId(value: String): Boolean = ID.matches(value)

        /** Newest first: `finished_at` descending, then `run_id` descending. */
        val NEWEST_FIRST: Comparator<AutomationRun> =
            compareByDescending<AutomationRun> { it.finishedAt }.thenByDescending { it.runId }

        fun formatInstant(epochMillis: Long): String =
            java.time.Instant.ofEpochMilli(epochMillis).atZone(java.time.ZoneOffset.UTC).format(INSTANT_FORMAT)

        /** Derives outcome and counts from per-artifact results (contract "Outcome and fix"). */
        fun classify(artifacts: List<Artifact>): Classification {
            val byDate = linkedMapOf<String, MutableList<ArtifactResult>>()
            artifacts.forEach { artifact ->
                byDate.getOrPut(ownerDate(artifact.ownerDate)) { mutableListOf() } += artifact.result
            }
            val sent = byDate.filterValues { results -> results.all { it == ArtifactResult.ACCEPTED } }.keys.sorted()
            val unsent = byDate.keys.filterNot { it in sent }.sorted()
            val results = artifacts.map { it.result }
            val outcome = when {
                byDate.isEmpty() -> Outcome.NOTHING_TO_SEND
                ArtifactResult.UNAUTHORIZED in results -> Outcome.SIGNED_OUT
                ArtifactResult.CONSENT_REQUIRED in results -> Outcome.CONSENT_REQUIRED
                ArtifactResult.QUOTA_EXCEEDED in results -> Outcome.STORAGE_FULL
                ArtifactResult.HISTORY_LIMIT in results -> Outcome.HISTORY_LIMIT
                unsent.isEmpty() -> Outcome.SENT
                sent.isNotEmpty() -> Outcome.PARTIAL
                else -> Outcome.FAILED
            }
            return Classification(
                outcome = outcome,
                sentDayCount = sent.size,
                firstSentDate = sent.firstOrNull(),
                lastSentDate = sent.lastOrNull(),
                unsentDates = unsent.take(MAX_LISTED_UNSENT_DATES),
                unsentDayCount = unsent.size,
            )
        }

        /** Builds and validates a record; throws [IllegalArgumentException] if a rule fails. */
        fun make(
            runId: String,
            automationId: String,
            trigger: Trigger,
            destination: Destination,
            finishedAt: String,
            metricCount: Int,
            artifacts: List<Artifact>,
        ): AutomationRun {
            val c = classify(artifacts)
            return AutomationRun(
                runId = runId,
                automationId = automationId,
                trigger = trigger,
                destination = destination,
                finishedAt = finishedAt,
                outcome = c.outcome,
                sentDayCount = c.sentDayCount,
                firstSentDate = c.firstSentDate,
                lastSentDate = c.lastSentDate,
                unsentDates = c.unsentDates,
                unsentDayCount = c.unsentDayCount,
                metricCount = metricCount,
            ).also { require(it.violation() == null) { "invalid run: ${it.violation()}" } }
        }

        /** Reads a record; null when any rule fails (dropped on read, never shown). Unknown keys are ignored. */
        fun fromJson(json: JsonObject): AutomationRun? = runCatching { parse(json) }.getOrNull()?.takeIf { it.violation() == null }

        fun fromJsonString(text: String): AutomationRun? =
            runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull()?.let(::fromJson)

        private fun parse(json: JsonObject): AutomationRun? {
            fun str(key: String): String? = (json[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
            fun nullableDate(key: String): Pair<Boolean, String?> = when (val value = json[key]) {
                null -> false to null
                JsonNull -> true to null
                is JsonPrimitive -> if (value.isString) true to value.content else false to null
                else -> false to null
            }
            fun count(key: String): Int? {
                val primitive = json[key] as? JsonPrimitive ?: return null
                if (primitive.isString || primitive.booleanOrNull != null) return null
                if (primitive.content.contains('.') || primitive.content.contains('e', ignoreCase = true)) return null
                val value = primitive.longOrNull ?: return null
                return if (value in 0..Int.MAX_VALUE) value.toInt() else null
            }
            if (str("schema") != SCHEMA) return null
            val version = json["schema_version"] as? JsonPrimitive ?: return null
            if (version.isString || version.booleanOrNull != null || version.content != SCHEMA_VERSION.toString()) return null
            val outcome = Outcome.entries.firstOrNull { it.wire == str("outcome") } ?: return null
            if (str("fix") != outcome.fix.wire) return null
            val (hasFirst, first) = nullableDate("first_sent_date")
            val (hasLast, last) = nullableDate("last_sent_date")
            if (!hasFirst || !hasLast) return null
            val listed = (json["unsent_dates"] as? JsonArray)?.map { element ->
                (element as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
            } ?: return null
            return AutomationRun(
                runId = str("run_id") ?: return null,
                automationId = str("automation_id") ?: return null,
                trigger = Trigger.entries.firstOrNull { it.wire == str("trigger") } ?: return null,
                destination = Destination.entries.firstOrNull { it.wire == str("destination") } ?: return null,
                finishedAt = str("finished_at") ?: return null,
                outcome = outcome,
                sentDayCount = count("sent_day_count") ?: return null,
                firstSentDate = first,
                lastSentDate = last,
                unsentDates = listed,
                unsentDayCount = count("unsent_day_count") ?: return null,
                metricCount = count("metric_count") ?: return null,
            )
        }

        private fun ownerDate(value: String): String {
            require(isOwnerDate(value)) { "invalid owner date" }
            return value
        }

        private fun isOwnerDate(value: String?): Boolean =
            value != null && DATE.matches(value) &&
                runCatching { LocalDate.parse(value) }.isSuccess

        private fun isInstant(value: String): Boolean =
            INSTANT.matches(value) &&
                try {
                    LocalDateTime.parse(value, INSTANT_FORMAT.withResolverStyle(java.time.format.ResolverStyle.STRICT))
                    true
                } catch (_: DateTimeParseException) {
                    false
                }
    }

    /** The first contract rule this record breaks, or null. */
    fun violation(): String? {
        if (!isValidId(runId)) return "run_id"
        if (!isValidId(automationId)) return "automation_id"
        if (!isInstant(finishedAt)) return "finished_at"
        if (outcome in STOPPED_OUTCOMES && destination != Destination.MYSELF_MD) {
            return "myself.md outcome on another destination"
        }
        if (sentDayCount < 0 || unsentDayCount < 0 || metricCount < 0) return "count"
        if (sentDayCount == 0) {
            if (firstSentDate != null || lastSentDate != null) return "sent dates without sent days"
        } else {
            if (!isOwnerDate(firstSentDate) || !isOwnerDate(lastSentDate)) return "owner date"
            if (firstSentDate!! > lastSentDate!!) return "sent range"
            if (sentDayCount == 1 && firstSentDate != lastSentDate) return "one sent day needs one date"
        }
        if (unsentDates.size > MAX_LISTED_UNSENT_DATES) return "unsent_dates"
        if (unsentDates.any { !isOwnerDate(it) }) return "owner date"
        if (unsentDates != unsentDates.toSortedSet().toList() || unsentDates.size > unsentDayCount) return "unsent_dates order"
        if (unsentDayCount > 0 && unsentDates.isEmpty()) return "unsent days must be listed"
        val sent = sentDayCount
        val unsent = unsentDayCount
        return when (outcome) {
            Outcome.NOTHING_TO_SEND -> "nothing_to_send with days".takeIf { sent + unsent != 0 }
            Outcome.SENT -> "sent with unsent days".takeIf { unsent != 0 || sent == 0 }
            Outcome.PARTIAL -> "partial counts".takeIf { sent == 0 || unsent == 0 }
            Outcome.FAILED -> "failed counts".takeIf { sent != 0 || unsent == 0 }
            Outcome.SIGNED_OUT, Outcome.CONSENT_REQUIRED, Outcome.STORAGE_FULL, Outcome.HISTORY_LIMIT ->
                "stopped run without unsent days".takeIf { unsent == 0 }
        }
    }

    fun toJson(): JsonObject = buildJsonObject {
        put("schema", SCHEMA)
        put("schema_version", SCHEMA_VERSION)
        put("run_id", runId)
        put("automation_id", automationId)
        put("trigger", trigger.wire)
        put("destination", destination.wire)
        put("finished_at", finishedAt)
        put("metric_count", metricCount)
        put("outcome", outcome.wire)
        put("fix", fix.wire)
        put("sent_day_count", sentDayCount)
        put("first_sent_date", firstSentDate?.let(::JsonPrimitive) ?: JsonNull)
        put("last_sent_date", lastSentDate?.let(::JsonPrimitive) ?: JsonNull)
        put("unsent_dates", JsonArray(unsentDates.map(::JsonPrimitive)))
        put("unsent_day_count", unsentDayCount)
    }

    /** English reference title (contract "Row copy"); the UI localizes from [outcome] and counts. */
    fun referenceTitle(): String = when (outcome) {
        Outcome.SENT -> if (sentDayCount == 1) "Sent 1 day" else "Sent $sentDayCount days"
        Outcome.PARTIAL -> "Sent $sentDayCount of ${sentDayCount + unsentDayCount} days"
        Outcome.STORAGE_FULL -> "Storage full"
        // Contract vector (automation-runs-v1 "Row copy"); renamed with the contracts in plan H4.
        // The UI shows R.string.automation_run_signed_out ("Signed out of Health.md Cloud").
        Outcome.SIGNED_OUT -> "Signed out of myself.md"
        Outcome.CONSENT_REQUIRED -> "Waiting for a parent or guardian"
        Outcome.HISTORY_LIMIT -> "Older than your history limit"
        Outcome.FAILED -> "Didn't send"
        Outcome.NOTHING_TO_SEND -> "Nothing new to send"
    }
}

/** Pure store semantics (contract "Store"), shared by the Room store and the vector test. */
object AutomationRunStoreRules {
    /** Replaces a run with the same id, then keeps the newest [AutomationRun.MAX_RUNS_PER_AUTOMATION]. */
    fun put(runs: List<AutomationRun>, record: AutomationRun): List<AutomationRun> =
        (runs.filterNot { it.runId == record.runId } + record)
            .sortedWith(AutomationRun.NEWEST_FIRST)
            .take(AutomationRun.MAX_RUNS_PER_AUTOMATION)
}
