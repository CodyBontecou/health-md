package com.healthmd.domain.billing

import com.healthmd.domain.model.HealthMetricCategory
import com.healthmd.domain.model.HealthMetricDefinition
import com.healthmd.domain.model.HealthMetrics
import com.healthmd.sharedsetup.ANDROID_SHARED_SETUP_ALIASES
import java.security.MessageDigest
import java.util.Base64
import kotlinx.serialization.Serializable

/**
 * What a clinic asks one patient for (daily-connection contract, "Requests"). Not signed and never
 * authority: only the patient's [ClinicDataChoice] makes the phone read or send anything.
 */
@Serializable
data class ClinicDataRequest(
    val revision: Int,
    /** Semantic ids from `data-types.json`, not the app's own metric ids. */
    val types: List<String>,
    /** Suggested 24-hour `HH:MM`, the patient's local time. */
    val sendAt: String,
) {
    init {
        require(revision >= 1 && types.size in 1..1_000 && types.toSet().size == types.size)
        require(types.all(TYPE_ID::matches) && ClinicDataChoice.isTime(sendAt))
    }

    companion object { val TYPE_ID = Regex("^[a-z0-9_.]{1,64}$") }
}

/**
 * What the patient chose to send: the only authority for a clinic send's data. Bound to one clinic
 * and endpoint and kept in the secure clinic record next to the consent.
 */
@Serializable
data class ClinicDataChoice(
    /** Everything the phone sends, sorted. May be empty: then nothing is sent. */
    val types: List<String> = emptyList(),
    /** Requested types the patient turned off, sorted. Never overlaps [types]. */
    val declined: List<String> = emptyList(),
    /** Types the patient turned on although the clinic had not asked; a later request never stops them. */
    val added: List<String> = emptyList(),
    val sendAt: String = DEFAULT_TIME,
) {
    /**
     * Follows a changed request: types the clinic no longer asks for stop, unless the patient
     * added them. Never adds anything.
     */
    fun following(request: ClinicDataRequest): ClinicDataChoice = copy(
        types = types.filter { it in request.types || it in added },
        declined = declined.filter { it in request.types },
    )

    /** Without types the contract has withdrawn; dropping one never turns another on. */
    fun withoutRetired(): ClinicDataChoice = if ((types + declined + added).none { it in ClinicDataCatalog.RETIRED }) this else copy(
        types = types - ClinicDataCatalog.RETIRED, declined = declined - ClinicDataCatalog.RETIRED, added = added - ClinicDataCatalog.RETIRED)

    companion object {
        const val DEFAULT_TIME = "07:00"
        private val TIME = Regex("^([01][0-9]|2[0-3]):[0-5][0-9]$")
        fun isTime(value: String): Boolean = TIME.matches(value)

        /** The patient's answer to [request]. [waiting]: requested types they have not decided on yet. */
        fun answer(
            chosen: Set<String>,
            sendAt: String,
            request: ClinicDataRequest?,
            waiting: Set<String> = emptySet(),
            previous: ClinicDataChoice? = null,
        ): ClinicDataChoice {
            require(isTime(sendAt))
            val types = chosen.filterTo(sortedSetOf()) { it in ClinicDataCatalog.ids }
            val requested = request?.types.orEmpty().filterTo(mutableSetOf()) { it in ClinicDataCatalog.ids }
            return ClinicDataChoice(
                types = types.toList(),
                declined = (requested - types - waiting).sorted(),
                added = ((types - requested) + previous?.added.orEmpty().filter { it in types }).sorted(),
                sendAt = sendAt,
            )
        }

        /**
         * What the review starts with: every requested type this phone has, except private ones,
         * which stay off until the patient turns them on.
         */
        fun suggested(request: ClinicDataRequest): Set<String> =
            ClinicDataCatalog.available(request.types).filterNotTo(linkedSetOf(), ClinicDataCatalog::isPrivate)
    }
}

/** A request the patient has not fully answered. Nothing in it is sent until they approve it. */
data class ClinicPendingRequest(
    val request: ClinicDataRequest,
    /** Requested types this phone has and the patient has not decided on, in the clinic's order. */
    val newTypes: List<String>,
    /** The clinic suggests another time than the one the patient sends at. */
    val newTime: String?,
) {
    companion object {
        fun of(request: ClinicDataRequest?, answered: ClinicDataRequest?, choice: ClinicDataChoice?): ClinicPendingRequest? {
            if (request == null || request == answered) return null
            val decided = choice?.let { it.types + it.declined }.orEmpty().toSet()
            val types = ClinicDataCatalog.available(request.types).filterNot { it in decided }
            val time = request.sendAt.takeIf { choice != null && it != answered?.sendAt && it != choice.sendAt }
            return if (types.isEmpty() && time == null) null else ClinicPendingRequest(request, types, time)
        }
    }
}

/** `PUT <api>selection` and the `selection` of `POST /v1/sponsorship/selection`. No health data. */
@Serializable
data class ClinicSelectionReport(
    val requestRevision: Int,
    val types: List<String>,
    val declined: List<String>,
    val sendAt: String,
    val platform: String,
) {
    companion object {
        fun of(choice: ClinicDataChoice, answered: ClinicDataRequest) =
            ClinicSelectionReport(answered.revision, choice.types, choice.declined, choice.sendAt, "android")
    }
}

/**
 * The types a patient can send from this phone: the app's own metric catalog under the contract's
 * semantic ids. `data-types.json` lists the same pairs; a contract test keeps them equal.
 */
object ClinicDataCatalog {
    /**
     * Sent as its own message without identity ([com.healthmd.domain.labs.LabResults]), never in the
     * daily export. It reads only Health Connect's laboratory category.
     */
    const val LAB_RESULTS = "clinical_lab_result_records"
    private const val MEDICAL_RESOURCES_METRIC = "medical_resources"

    /** Whole medical records, which name people: offered by an earlier test build and never again. */
    val RETIRED = setOf("android.medical_resources")

    /** Shown apart and never turned on for the patient (`"private": true` in data-types.json). */
    val privateCategories = setOf(HealthMetricCategory.MINDFULNESS, HealthMetricCategory.REPRODUCTIVE,
        HealthMetricCategory.SYMPTOMS, HealthMetricCategory.MEDICATIONS, HealthMetricCategory.OTHER)

    /** Health Connect's light sleep is not Apple's core sleep, so it keeps its own id. */
    private val semanticIds: Map<String, String> =
        ANDROID_SHARED_SETUP_ALIASES.values.associate { it.androidSelectionId to it.semanticId } +
            ("sleep_light" to "sleep_light") + (MEDICAL_RESOURCES_METRIC to LAB_RESULTS)

    /** Contract id to the app's metric, in the app's order. */
    val metrics: Map<String, HealthMetricDefinition> =
        HealthMetrics.allMetrics.mapNotNull { metric -> semanticIds[metric.id]?.let { it to metric } }.toMap()
    val ids: Set<String> get() = metrics.keys
    /** The app's groups. Lab results are a group of their own. */
    val categories: List<HealthMetricCategory> = metrics.filterKeys { it != LAB_RESULTS }.values.map { it.category }.distinct()

    fun available(types: Collection<String>): List<String> = types.filter { it in metrics }
    fun isPrivate(type: String): Boolean = metrics[type]?.let { it.category in privateCategories } ?: true
    fun inCategory(category: HealthMetricCategory): List<String> = metrics.filter { (id, metric) -> id != LAB_RESULTS && metric.category == category }.keys.toList()

    /** The app's metric ids behind contract [types] in the daily export. Medical records are never among them. */
    fun metricIds(types: Collection<String>): Set<String> =
        types.filter { it != LAB_RESULTS }.mapNotNullTo(sortedSetOf()) { metrics[it]?.id }
}

/**
 * The key a phone uses on the clinic's own server: reads its request and reports its selection,
 * nothing else. Derived from the invitation code, so it never travels in a link or through Health.md.
 */
object ClinicRequestKey {
    fun derive(invitationCode: String): String = derive("healthmd-clinic-request-v1", invitationCode)

    /**
     * Tells the clinic which patient an upload is from. Sent only to the clinic's endpoint; the
     * clinic keeps only its hash, and Health.md never receives it.
     */
    fun deriveUpload(invitationCode: String): String = derive("healthmd-clinic-upload-v1", invitationCode)

    private fun derive(label: String, code: String): String = Base64.getUrlEncoder().withoutPadding().encodeToString(
        MessageDigest.getInstance("SHA-256").digest("$label\n$code".toByteArray(Charsets.UTF_8)))
}
