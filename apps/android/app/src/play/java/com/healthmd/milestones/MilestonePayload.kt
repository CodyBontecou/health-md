package com.healthmd.milestones

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The `POST /_i/v1/app-events` body. Exactly these keys; nothing else is ever sent. */
object MilestonePayload {
    private val versionPattern = Regex("""^\d{1,3}\.\d{1,3}(\.\d{1,3})?$""")

    /** `MAJOR.MINOR[.PATCH]` only; a suffixed version (`-e2e`, `-debug`) is never sent. */
    fun sanitizedVersion(versionName: String?): String? = versionName?.takeIf { versionPattern.matches(it) }

    fun json(basis: ConsentBasis, version: String, events: List<MilestoneEvent>): String {
        require(events.size in 1..MilestoneLedger.MAX_BATCH) { "a batch has 1-${MilestoneLedger.MAX_BATCH} events" }
        return JsonObject(
            linkedMapOf(
                "consent" to JsonPrimitive(basis.wire),
                "platform" to JsonPrimitive(PLATFORM),
                "version" to JsonPrimitive(version),
                "events" to JsonArray(
                    events.map { JsonObject(linkedMapOf("name" to JsonPrimitive(it.name), "label" to JsonPrimitive(it.label))) },
                ),
            ),
        ).toString()
    }

    const val PLATFORM = "android"
}
