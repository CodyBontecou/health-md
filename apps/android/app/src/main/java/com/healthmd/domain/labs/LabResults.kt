package com.healthmd.domain.labs

import java.math.BigDecimal
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import java.util.Locale
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/**
 * One lab record as the phone read it. [resource] is raw FHIR and names the patient and clinicians:
 * it is parsed on the phone and never stored, sent or logged. [source] only feeds the result's hash.
 */
data class LabRecord(val source: String, val resource: JsonElement?) {
    override fun toString(): String = "LabRecord"
}

/**
 * One lab result without identity: what a clinic is sent and what the Clinician Report shows.
 * [collected] is as the lab wrote it and may be only a date.
 */
data class LabResult(
    val id: String,
    val status: String,
    val collected: String,
    val collectedAt: Instant,
    /** The patient's local day. */
    val day: LocalDate,
    val name: String? = null,
    val loinc: String? = null,
    val value: Double? = null,
    val comparator: String? = null,
    val unit: String? = null,
    val text: String? = null,
    /** The record holds something the phone does not pass on, usually free text. */
    val valueOmitted: Boolean = false,
    val referenceLow: Double? = null,
    val referenceHigh: Double? = null,
    /** The lab's own code, such as `H`. */
    val flag: String? = null,
) {
    /** The lab withdrew it; it carries no name or value. */
    val isWithdrawn: Boolean get() = status == LabResults.WITHDRAWN
}

/** The results of a clinic message's rolling window. */
data class LabResultsWindow(
    val start: LocalDate,
    val end: LocalDate,
    val results: List<LabResult>,
    val truncated: Boolean,
)

/**
 * Reads lab results out of FHIR observations (R4 and DSTU2). Must match
 * `packages/contracts/clinic-sponsorship/v1/lab-results.mjs`; its fixtures are the test.
 * It neither interprets nor compares results.
 */
object LabResults {
    const val MESSAGE_TYPE = "clinic-lab-results.v1"
    const val WINDOW_DAYS = 90
    const val MAX_RESULTS = 2000
    internal const val WITHDRAWN = "entered-in-error"

    private val SENT = setOf("final", "amended", "corrected", "preliminary")
    private val FLAGS = setOf("H", "L", "HH", "LL", "HU", "LU", "N", "A", "AA", "POS", "NEG", "IND", "DET", "ND", "R", "NR", "WR")
    /** Free text can name people, so only a number or one of these words is ever taken from it. */
    private val WORDS = setOf("negative", "positive", "detected", "not detected", "reactive", "non-reactive", "nonreactive",
        "non reactive", "normal", "abnormal", "trace", "none", "none seen", "absent", "present", "indeterminate", "equivocal",
        "small", "moderate", "large")
    private val COMPARATORS = setOf("<", "<=", ">=", ">")
    private val NUMBER = Regex("(<=|>=|<|>)?(-?[0-9]{1,12}(?:\\.[0-9]{1,8})?)")
    private val DATE = Regex("([0-9]{4})-([0-9]{2})-([0-9]{2})" +
        "(?:T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\\.([0-9]{1,9}))?(?:Z|([+-])([0-9]{2}):([0-9]{2})))?")
    private val LOINC = Regex("[0-9]{1,7}-[0-9]")
    private val VALUE_KEY = Regex("value[A-Z].*", RegexOption.DOT_MATCHES_ALL)

    /** The clinic message's 90 days ending [today]. */
    fun normalize(records: List<LabRecord>, today: LocalDate, zone: ZoneId): LabResultsWindow {
        val start = today.minusDays(WINDOW_DAYS - 1L)
        val all = between(records, start, today, zone)
        return LabResultsWindow(start, today, all.take(MAX_RESULTS), all.size > MAX_RESULTS)
    }

    /** Every result collected from [start] to [end], newest first. */
    fun between(records: List<LabRecord>, start: LocalDate, end: LocalDate, zone: ZoneId): List<LabResult> {
        val results = LinkedHashMap<String, LabResult>()
        for (record in records) {
            val resource = record.resource as? JsonObject ?: continue
            val resourceId = resource["id"].string()
            if (resource["resourceType"].string() != "Observation" || resourceId.label(200) == null) continue
            val status = resource["status"].string()
            if (status == null || (status != WITHDRAWN && status !in SENT)) continue
            val collected = sequenceOf(resource["effectiveDateTime"], (resource["effectivePeriod"] as? JsonObject)?.get("start"),
                resource["issued"]).mapNotNull { it.string() }.firstOrNull(DATE::matches) ?: continue
            val at = instant(collected) ?: continue
            // A date on its own is compared as written; it has no time zone.
            val written = collected.length == DATE_LENGTH
            val day = if (written) at.atZone(java.time.ZoneOffset.UTC).toLocalDate() else at.atZone(zone).toLocalDate()
            if ((if (written) collected else day.toString()).let { it < start.toString() || it > end.toString() }) continue

            fun add(item: JsonObject, suffix: String) {
                val base = LabResult(hash(record.source, resourceId + suffix), status, collected, at, day)
                if (base.isWithdrawn) { results[base.id] = base; return }
                val named = base.named(item["code"]) ?: return
                results[base.id] = named.valued(item)?.ranged(item)?.copy(flag = flag(item)) ?: return
            }
            add(resource, "")
            resource["component"].list().forEachIndexed { index, item -> if (item is JsonObject) add(item, "#$index") }
        }
        return results.values.sortedWith(compareByDescending<LabResult> { it.collectedAt }.thenBy { it.id })
    }

    /** The clinic message, or null when there is nothing to send. */
    fun message(window: LabResultsWindow, exportedAt: Instant): String? = if (window.results.isEmpty()) null else buildJsonObject {
        put("type", "healthmd.clinic_lab_results")
        put("version", 1)
        put("exported_at", Instant.ofEpochSecond(exportedAt.epochSecond).toString())
        put("source", "android")
        putWindow(window)
    }.toString()

    internal fun JsonObjectBuilder.putWindow(window: LabResultsWindow) {
        putJsonObject("window") { put("start", window.start.toString()); put("end", window.end.toString()) }
        put("truncated", window.truncated)
        putJsonArray("results") { window.results.forEach { add(json(it)) } }
    }

    private fun json(result: LabResult): JsonObject = buildJsonObject {
        put("id", result.id)
        put("status", result.status)
        put("collected", result.collected)
        result.name?.let { put("name", it) }
        result.loinc?.let { put("loinc", it) }
        result.value?.let { put("value", number(it)) }
        result.comparator?.let { put("comparator", it) }
        result.unit?.let { put("unit", it) }
        result.text?.let { put("text", it) }
        if (result.valueOmitted) put("value_omitted", true)
        if (result.referenceLow != null || result.referenceHigh != null) putJsonObject("reference_range") {
            result.referenceLow?.let { put("low", number(it)) }
            result.referenceHigh?.let { put("high", number(it)) }
        }
        result.flag?.let { put("flag", it) }
    }

    /** 131, not 131.0. */
    private fun number(value: Double): JsonPrimitive =
        if (value % 1.0 == 0.0 && kotlin.math.abs(value) < 1e15) JsonPrimitive(value.toLong())
        else JsonPrimitive(BigDecimal.valueOf(value).stripTrailingZeros())

    private fun LabResult.named(code: JsonElement?): LabResult? {
        if (code !is JsonObject) return null
        val codings = code["coding"].list().filterIsInstance<JsonObject>()
        val loinc = codings.firstOrNull { it["system"].string() == "http://loinc.org" && it["code"].string()?.let(LOINC::matches) == true }
        val name = loinc?.get("display").string().label(200) ?: codings.firstNotNullOfOrNull { it["display"].string().label(200) }
            ?: code["text"].string().label(200) ?: return null
        return copy(name = name, loinc = loinc?.get("code").string())
    }

    private fun LabResult.valued(item: JsonObject): LabResult? {
        val quantity = item["valueQuantity"] as? JsonObject
        quantity?.get("value").number()?.let { value ->
            return copy(value = value, comparator = quantity?.get("comparator").string()?.takeIf { it in COMPARATORS },
                unit = quantity?.get("unit").string().label(40) ?: quantity?.get("code").string().label(40))
        }
        (item["valueCodeableConcept"] as? JsonObject)?.let { concept ->
            // A coded answer is safe; one without a code is free text.
            val coded = concept["coding"].list().filterIsInstance<JsonObject>()
                .filter { it["system"].string().label(500) != null && it["code"].string().label(100) != null }
                .firstNotNullOfOrNull { it["display"].string().label(100) }
            return if (coded != null) copy(text = coded) else worded(concept["text"].string()) ?: copy(valueOmitted = true)
        }
        item["valueString"].string()?.let { return worded(it) ?: copy(valueOmitted = true) }
        item["valueInteger"].number()?.let { return copy(value = it) }
        return if (item.keys.any(VALUE_KEY::matches)) copy(valueOmitted = true) else null
    }

    private fun LabResult.worded(value: String?): LabResult? {
        val text = value?.trim(::isSpace).orEmpty()
        val sign = COMPARATORS.filter(text::startsWith).maxByOrNull(String::length).orEmpty()
        NUMBER.matchEntire(sign + text.drop(sign.length).trimStart(::isSpace))?.let { match ->
            return copy(value = match.groupValues[2].toDouble(), comparator = match.groupValues[1].takeIf(String::isNotEmpty))
        }
        return text.lowercase(Locale.ROOT).takeIf { it in WORDS }?.let { copy(text = it) }
    }

    private fun LabResult.ranged(item: JsonObject): LabResult {
        val first = item["referenceRange"].list().firstNotNullOfOrNull { it as? JsonObject }
        fun bound(key: String) = (first?.get(key) as? JsonObject)?.get("value").number()
        return copy(referenceLow = bound("low"), referenceHigh = bound("high"))
    }

    /** R4 has a list of concepts, DSTU2 a single one. */
    private fun flag(item: JsonObject): String? {
        val concepts = item["interpretation"].let { it as? JsonArray ?: listOfNotNull(it) }
        return concepts.filterIsInstance<JsonObject>().flatMap { it["coding"].list() }.filterIsInstance<JsonObject>()
            .firstNotNullOfOrNull { coding -> coding["code"].string()?.takeIf { it in FLAGS } }
    }

    /** Accepts exactly what the reference does: any day to 31, 24:00:00, whole milliseconds. */
    private fun instant(text: String): Instant? {
        val parts = DATE.matchEntire(text)?.groupValues ?: return null
        fun int(index: Int) = parts[index].ifEmpty { "0" }.toInt()
        val (hour, minute, second) = Triple(int(4), int(5), int(6))
        val millis = parts[7].take(3).padEnd(3, '0').toInt()
        if (int(2) !in 1..12 || int(3) !in 1..31 || minute > 59 || second > 59 || int(9) > 23 || int(10) > 59) return null
        if (hour > 24 || (hour == 24 && (minute != 0 || second != 0 || millis != 0))) return null
        val offset = (int(9) * 60L + int(10)) * if (parts[8] == "-") -1 else 1
        val seconds = LocalDate.of(int(1), int(2), 1).plusDays(int(3) - 1L).toEpochDay() * 86_400 +
            hour * 3_600L + minute * 60 + second - offset * 60
        return Instant.ofEpochSecond(seconds, millis * 1_000_000L)
    }

    private fun hash(source: String, id: String): String = Base64.getUrlEncoder().withoutPadding().encodeToString(
        MessageDigest.getInstance("SHA-256").digest("healthmd-lab-result-v1\n$source\n$id".toByteArray(Charsets.UTF_8))).take(22)

    private fun JsonElement?.string(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun JsonElement?.number(): Double? =
        (this as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull()?.takeIf(Double::isFinite)
    private fun JsonElement?.list(): List<JsonElement> = this as? JsonArray ?: emptyList()

    private fun String?.label(max: Int): String? = this?.trim(::isSpace)
        ?.takeIf { it.isNotEmpty() && it.length <= max && it.none { char -> char < ' ' || char == '\u007f' } }

    /** ECMAScript white space, which the reference trims. */
    private fun isSpace(char: Char): Boolean = char in "\t\n\u000b\u000c\r \u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff" ||
        char in '\u2000'..'\u200a'

    private const val DATE_LENGTH = 10
}
