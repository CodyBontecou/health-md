package com.healthmd.sharedsetup

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.mutablePreferencesOf
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileDateWindow
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportTarget
import java.security.MessageDigest
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/** Compares a closed reply to rows captured from the actual Android transaction. */
internal object SharedSetupCandidateAssertions {
    fun compare(
        observe: (JsonObject, JsonObject) -> JsonObject,
        source: JsonObject,
        selection: List<String>,
        mode: SharedSetupV2ProfileImportMode,
        before: Preferences,
        native: Preferences,
        identities: Map<String, String>,
    ) {
        val beforeProfiles = profiles(before)
        val nativeSchedules = schedules(native)
        val scheduleIds = nativeSchedules.map { it.profileId }.toSet()
        val persistence = SharedSetupV2ProfilePersistence
        val rawPreimage = buildJsonObject {
            before.asMap().entries.sortedBy { it.key.name }.forEach { (key, value) ->
                put(key.name, when (value) {
                    is String -> JsonPrimitive(value)
                    is Set<*> -> stringList(value.map { it as String }.sorted())
                    else -> error("Unexpected synthetic preference type")
                })
            }
        }
        val revision = MessageDigest.getInstance("SHA-256")
            .digest(rawPreimage.toString().encodeToByteArray())
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        val snapshot = buildJsonObject {
            put("revision", revision)
            put("activeProfileId", JsonPrimitive(before[persistence.activeProfileIdKey]))
            put("profiles", JsonArray(beforeProfiles.map {
                buildJsonObject { put("profileId", it.id); put("name", it.name) }
            }))
            put("schedules", JsonArray(schedules(before).map {
                // Android's schedule key is the profile UUID.
                buildJsonObject { put("scheduleId", it.profileId); put("profileId", it.profileId) }
            }))
            put("sidecarProfileIds", stringList(sidecar(before).map { it.profileId }))
            put("blockedProfileIds", stringList(before[persistence.blockedProfileIdsKey].orEmpty().sorted()))
        }
        val response = observe(source, buildJsonObject {
            put("mode", mode.name.lowercase())
            put("selectedBundleIds", stringList(selection))
            put("expectedRevision", revision)
            put("snapshot", snapshot)
            put("identities", JsonArray(identities.map { (bundleId, profileId) ->
                buildJsonObject {
                    put("bundleId", bundleId)
                    put("profileId", profileId)
                    put("scheduleId", JsonPrimitive(profileId.takeIf(scheduleIds::contains)))
                }
            }))
        })
        assertThat(response.boolean("ok")).isTrue()
        val candidate = response.jsonObject("candidate")
        assertThat(candidate.string("baseRevision")).isEqualTo(revision)
        assertThat(candidate.jsonArray("selectedBundleIds")).isEqualTo(stringList(identities.keys.toList()))
        assertThat(candidate.string("activeProfileId")).isEqualTo(native[persistence.activeProfileIdKey])
        assertThat(candidate.jsonArray("blockedProfileIds").map { it.jsonPrimitive.content })
            .containsExactlyElementsIn(native[persistence.blockedProfileIdsKey].orEmpty())

        val imported = candidate.jsonArray("importedProfiles").map { it.jsonObject }
        val retained = candidate.jsonArray("retainedProfileIds").map { it.jsonPrimitive.content }
            .map { id -> beforeProfiles.single { it.id == id } }
        val nativeProfiles = profiles(native)
        assertThat(nativeProfiles.take(retained.size)).isEqualTo(retained)
        assertThat(nativeProfiles.drop(retained.size).map { it.id to it.name })
            .isEqualTo(imported.map { it.string("profileId") to it.string("name") })
        imported.zip(nativeProfiles.drop(retained.size)).forEach { (shadow, actual) ->
            assertThat(shadow.getValue("folderBindingId")).isEqualTo(JsonNull)
            assertThat(shadow.getValue("apiEndpointBindingId")).isEqualTo(JsonNull)
            assertThat(actual.folderUri).isNull()
            assertThat(actual.apiEndpointUrl).isNull()
            val intent = shadow.jsonObject("review").jsonObject("source").jsonObject("destination").string("kind")
            assertThat(actual.target).isEqualTo(androidTarget(intent))
        }

        val beforeSchedules = schedules(before)
        val retainedSchedules = candidate.jsonArray("retainedScheduleIds").map { value ->
            beforeSchedules.single { it.profileId == value.jsonPrimitive.content }
        }
        assertThat(nativeSchedules.take(retainedSchedules.size)).isEqualTo(retainedSchedules)
        val importedSchedules = candidate.jsonArray("importedSchedules").map { it.jsonObject }
        val nativeImportedSchedules = nativeSchedules.drop(retainedSchedules.size)
        assertThat(nativeImportedSchedules.map { it.profileId }).isEqualTo(importedSchedules.map { it.string("profileId") })
        importedSchedules.zip(nativeImportedSchedules).forEach { (shadow, actual) ->
            val intent = persistence.json.decodeFromJsonElement(SharedSetupV2Schedule.serializer(), shadow.getValue("intent"))
            assertThat(shadow.string("scheduleId")).isEqualTo(actual.profileId)
            assertThat(actual.isEnabled).isFalse()
            assertThat(shadow.boolean("isEnabled")).isFalse()
            assertThat(actual.anchorEpochDay).isEqualTo(LocalDate.parse(intent.cadence.anchorDate).toEpochDay())
            assertThat(actual.weekdayIso).isEqualTo(intent.weekday)
            assertThat(actual.hour).isEqualTo(intent.localTime.hour)
            assertThat(actual.minute).isEqualTo(intent.localTime.minute)
            assertThat(actual.cadenceValue).isEqualTo(intent.cadence.value)
            val cadenceUnit = when (intent.cadence.unit) {
                "days" -> ScheduledProfileCadenceUnit.DAY
                "weeks" -> ScheduledProfileCadenceUnit.WEEK
                "months" -> ScheduledProfileCadenceUnit.MONTH
                else -> error("Unexpected synthetic cadence unit")
            }
            assertThat(actual.cadenceUnit).isEqualTo(cadenceUnit)
            assertThat(actual.dateWindow).isEqualTo(ScheduledProfileDateWindow.PAST_COMPLETE_DAYS)
            assertThat(actual.lookbackDays).isEqualTo(intent.lookbackDays)
            assertThat(actual.zoneId).isEqualTo("America/New_York")
            assertThat(actual.lastSuccessEpochMillis).isNull()
            assertThat(actual.lastRefreshSuccessEpochMillis).isNull()
            assertThat(actual.pendingExports).isEmpty()
        }

        val beforeSidecar = sidecar(before)
        val retainedSidecar = candidate.jsonArray("retainedSidecarProfileIds").map { value ->
            beforeSidecar.single { it.profileId == value.jsonPrimitive.content }
        }
        val importedSidecar = candidate.jsonArray("importedSidecarRows").map { value ->
            val row = value.jsonObject
            SharedSetupV2StoredProfileStateRow(
                profileId = row.string("profileId"),
                sourceBundleId = row.string("sourceBundleId"),
                sourceProfile = persistence.json.decodeFromJsonElement(SharedSetupV2Profile.serializer(), row.getValue("sourceProfile")),
                unsupportedSemanticIds = row.jsonArray("unsupportedSemanticIds").map { it.jsonPrimitive.content },
            )
        }
        assertThat(sidecar(native)).isEqualTo(retainedSidecar + importedSidecar)
    }

    private fun stringList(values: List<String>): JsonArray = JsonArray(values.map(::JsonPrimitive))

    fun sidecar(preferences: Preferences): List<SharedSetupV2StoredProfileStateRow> =
        SharedSetupV2ProfilePersistence.decodeProfileStateOrNull(
            preferences[SharedSetupV2ProfilePersistence.profileStateKey],
        )?.profiles.orEmpty()

    fun profiles(preferences: Preferences): List<ExportProfile> {
        val raw = preferences[SharedSetupV2ProfilePersistence.profilesKey]
            ?: return emptyList()
        return SharedSetupV2ProfilePersistence.json.decodeFromString(
            SharedSetupV2ProfilePersistence.profileListSerializer,
            raw,
        )
    }

    fun schedules(preferences: Preferences): List<ScheduledProfileEntry> {
        val raw = preferences[SharedSetupV2ProfilePersistence.scheduledProfileEntriesKey]
            ?: return emptyList()
        return SharedSetupV2ProfilePersistence.json.decodeFromString(
            SharedSetupV2ProfilePersistence.scheduleListSerializer,
            raw,
        )
    }

    private fun androidTarget(intent: String): ExportTarget =
        if (intent == "api_endpoint") ExportTarget.API_ENDPOINT else ExportTarget.DEVICE_FOLDER
}

private fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content
private fun JsonObject.boolean(key: String) = getValue(key).jsonPrimitive.boolean
private fun JsonObject.jsonObject(key: String) = getValue(key).jsonObject
private fun JsonObject.jsonArray(key: String) = getValue(key).jsonArray

internal val syntheticSharedSetupRegistry: SharedSetupMetricRegistry = object : SharedSetupMetricRegistry {
    override val version: Int = 1
    override val sha256: String = "b".repeat(64)
    override val bySemanticId: Map<String, SharedSetupRegistryBinding> = listOf(
        SharedSetupRegistryBinding(
            semanticId = "steps",
            appleSelectionId = "steps",
            androidSelectionId = "steps",
            equivalence = "platform_exact_or_unavailable",
        ),
        SharedSetupRegistryBinding(
            semanticId = "active_energy",
            appleSelectionId = "active_energy",
            androidSelectionId = "active_calories",
            equivalence = "mapped_alias",
        ),
    ).associateBy { it.semanticId }
    override val byAndroidSelectionId: Map<String, SharedSetupRegistryBinding> =
        bySemanticId.values.mapNotNull { binding ->
            binding.androidSelectionId?.let { it to binding }
        }.toMap()
}

/** Faults the first post-commit readback so verified rollback must engage. */
internal class OneReadVerificationFaultDataStore(
    private val delegate: DataStore<Preferences>,
) : DataStore<Preferences> {
    private val updates = AtomicInteger(0)
    private val faultNextRead = AtomicBoolean(false)
    var attempted: Preferences? = null
        private set

    override val data: Flow<Preferences> = delegate.data.map { preferences ->
        if (faultNextRead.compareAndSet(true, false)) {
            preferences.mutableCopy().apply {
                this[SharedSetupV2ProfilePersistence.activeProfileIdKey] =
                    "verification-corrupt"
            }
        } else {
            preferences
        }
    }

    override suspend fun updateData(
        transform: suspend (t: Preferences) -> Preferences,
    ): Preferences = delegate.updateData(transform).also {
        if (updates.incrementAndGet() == 1) {
            attempted = it
            faultNextRead.set(true)
        }
    }
}

@Suppress("UNCHECKED_CAST")
private fun Preferences.mutableCopy(): MutablePreferences = mutablePreferencesOf().also { copy ->
    asMap().forEach { (key, value) ->
        copy[key as Preferences.Key<Any>] = value
    }
}
