package com.healthmd.milestones

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The website's consent rule for this visitor's region (`GET /_i/region`). */
enum class RegionRule(val wire: String) {
    OPT_IN("opt-in"),
    OPT_OUT("opt-out");

    companion object {
        fun fromWire(value: String?): RegionRule? = entries.firstOrNull { it.wire == value?.trim()?.lowercase() }

        /** `{ "rule": "opt-in" | "opt-out" }`; anything else is no answer. */
        fun parseResponse(body: String): RegionRule? = runCatching {
            fromWire(Json.parseToJsonElement(body).jsonObject["rule"]?.jsonPrimitive?.content)
        }.getOrNull()
    }
}

/** What the user chose on the Welcome prompt or the Settings switch. */
enum class SharingChoice { UNSET, ALLOWED, DECLINED }

/** The payload's `consent` value. */
enum class ConsentBasis(val wire: String) { DEFAULT("default"), EXPLICIT("explicit") }

/** What the Welcome step shows about anonymous setup counts. */
enum class WelcomeConsent {
    /** One muted line: counts are on and can be turned off in Settings. */
    NOTICE,
    /** Opt-in region, no decision yet: Allow / No thanks. */
    PROMPT,
    /** Turned off: nothing. */
    NONE,
}

/**
 * Consent state machine (`docs/analytics/app-milestones.md`, "Consent"). [rule] is null until the
 * region answer arrives; without one the user is treated as opt-in.
 */
data class MilestoneConsent(val rule: RegionRule?, val choice: SharingChoice) {
    val effectiveRule: RegionRule get() = rule ?: RegionRule.OPT_IN

    /** Null while sharing is off. */
    val basis: ConsentBasis?
        get() = when (choice) {
            SharingChoice.ALLOWED -> ConsentBasis.EXPLICIT
            SharingChoice.DECLINED -> null
            SharingChoice.UNSET -> if (effectiveRule == RegionRule.OPT_OUT) ConsentBasis.DEFAULT else null
        }

    val sharing: Boolean get() = basis != null

    val welcome: WelcomeConsent
        get() = when {
            sharing -> WelcomeConsent.NOTICE
            choice == SharingChoice.UNSET -> WelcomeConsent.PROMPT
            else -> WelcomeConsent.NONE
        }
}
