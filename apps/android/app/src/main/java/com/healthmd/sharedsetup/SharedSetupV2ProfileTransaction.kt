package com.healthmd.sharedsetup

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import com.healthmd.data.settings.ExportProfilePersistence
import androidx.datastore.preferences.core.mutablePreferencesOf
import com.healthmd.data.scheduler.ScheduledProfileCadenceUnit
import com.healthmd.data.scheduler.ScheduledProfileDateWindow
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.APIExportEndpoint
import com.healthmd.domain.model.BulletStyle
import com.healthmd.domain.model.CompatibilitySchemaProfile
import com.healthmd.domain.model.CustomFrontmatterField
import com.healthmd.domain.model.DailyNoteInjectionSettings
import com.healthmd.domain.model.DataTypeSelection
import com.healthmd.domain.model.DateFormatPreference
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportProfile
import com.healthmd.domain.model.ExportProfileRules
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.FrontmatterConfiguration
import com.healthmd.domain.model.FrontmatterKeyStyle
import com.healthmd.domain.model.IndividualTrackingSettings
import com.healthmd.domain.model.MarkdownTemplateConfig
import com.healthmd.domain.model.MarkdownTemplateStyle
import com.healthmd.domain.model.MetricSelectionState
import com.healthmd.domain.model.MetricTrackingConfig
import com.healthmd.domain.model.RawSnapshotSettings
import com.healthmd.domain.model.TimeFormatPreference
import com.healthmd.domain.model.UnitPreference
import com.healthmd.domain.model.WriteMode
import com.healthmd.rawexport.ExportMode
import com.healthmd.rawexport.RawExportFormat
import com.healthmd.rawexport.RawSnapshotScope
import java.net.URI
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** Explicit mutation mode for one validated Shared Setup v2 profile import. */
enum class SharedSetupV2ProfileImportMode {
    ADD,
    REPLACE,
}

/** Bounded, non-secret failure classification for profile transaction callers. */
enum class SharedSetupV2ProfileTransactionFailure {
    INVALID_PLAN,
    INVALID_SELECTION,
    INVALID_STORED_STATE,
    PROFILE_LIMIT_EXCEEDED,
    INVALID_GENERATED_ID,
    SIDECAR_LIMIT_EXCEEDED,
    UNDO_LIMIT_EXCEEDED,
    COMMIT_VERIFICATION_FAILED,
    ROLLBACK_NOT_VERIFIED,
    NO_UNDO,
    UNDO_VERIFICATION_FAILED,
}

class SharedSetupV2ProfileTransactionException(
    val reason: SharedSetupV2ProfileTransactionFailure,
    cause: Throwable? = null,
) : IllegalStateException(
    when (reason) {
        SharedSetupV2ProfileTransactionFailure.INVALID_PLAN ->
            "The reviewed Shared Setup v2 import plan is no longer valid."
        SharedSetupV2ProfileTransactionFailure.INVALID_SELECTION ->
            "Select one or more unambiguous Shared Setup v2 profiles."
        SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE ->
            "The saved export-profile state is invalid and was not changed."
        SharedSetupV2ProfileTransactionFailure.PROFILE_LIMIT_EXCEEDED ->
            "The export-profile limit would be exceeded."
        SharedSetupV2ProfileTransactionFailure.INVALID_GENERATED_ID ->
            "A fresh native profile identity could not be created safely."
        SharedSetupV2ProfileTransactionFailure.SIDECAR_LIMIT_EXCEEDED ->
            "The preserved Shared Setup v2 profile state exceeds 4 MiB."
        SharedSetupV2ProfileTransactionFailure.UNDO_LIMIT_EXCEEDED ->
            "The Shared Setup v2 Undo snapshot exceeds 8 MiB."
        SharedSetupV2ProfileTransactionFailure.COMMIT_VERIFICATION_FAILED ->
            "Shared Setup v2 persistence verification failed."
        SharedSetupV2ProfileTransactionFailure.ROLLBACK_NOT_VERIFIED ->
            "Shared Setup v2 failed and the previous profile state could not be verified as restored."
        SharedSetupV2ProfileTransactionFailure.NO_UNDO ->
            "No Shared Setup v2 profile import is available to undo."
        SharedSetupV2ProfileTransactionFailure.UNDO_VERIFICATION_FAILED ->
            "Shared Setup v2 Undo could not be verified safely."
    },
    cause,
)

/** Frozen aggregate sidecar shape. Rows are ordered as a subsequence of native profile order. */
@Serializable
data class SharedSetupV2StoredProfileState(
    val version: Int = SHARED_SETUP_V2_PROFILE_STATE_VERSION,
    val profiles: List<SharedSetupV2StoredProfileStateRow>,
)

@Serializable
data class SharedSetupV2StoredProfileStateRow(
    @SerialName("profile_id") val profileId: String,
    @SerialName("source_bundle_id") val sourceBundleId: String,
    @SerialName("source_profile") val sourceProfile: SharedSetupV2Profile,
    @SerialName("unsupported_semantic_ids") val unsupportedSemanticIds: List<String>,
)

/** Gate result deliberately carries no profile name, endpoint, URI, or other user-authored text. */
sealed interface SharedSetupV2ProfileExecutionAccess {
    data object Allowed : SharedSetupV2ProfileExecutionAccess
    data object DestinationRebindRequired : SharedSetupV2ProfileExecutionAccess
}

class SharedSetupV2ProfileBlockedException : IllegalStateException(
    "This imported profile requires an explicit local destination rebind before it can run.",
)

data class SharedSetupV2ProfileApplyResult(
    val mode: SharedSetupV2ProfileImportMode,
    val selectedBundleIds: List<String>,
    val nativeProfileIdsByBundleId: Map<String, String>,
    val activeProfileId: String,
    val canUndo: Boolean = true,
)

@Serializable
private data class SharedSetupV2LogicalProfileState(
    val profiles: List<ExportProfile>,
    @SerialName("active_profile_id") val activeProfileId: String?,
    @SerialName("scheduled_profile_entries") val scheduledProfileEntries: List<ScheduledProfileEntry>,
    @SerialName("profile_state") val profileState: SharedSetupV2StoredProfileState?,
    @SerialName("blocked_profile_ids") val blockedProfileIds: List<String>,
)

@Serializable
private data class SharedSetupV2UndoPayload(
    val version: Int = SHARED_SETUP_V2_UNDO_VERSION,
    val previous: SharedSetupV2LogicalProfileState? = null,
    val raw: RawProfileState? = null,
)

/** Exact local bytes and key absence, including downgrade keys and lazy migration state. */
@Serializable
private data class RawProfileState(
    val legacyProfiles: String?,
    val legacyActive: String?,
    val envelope: String?,
    val envelopeActive: String?,
    val schedules: String?,
    val sidecar: String?,
    val blocked: Set<String>?,
) {
    fun write(prefs: MutablePreferences) {
        fun put(key: Preferences.Key<String>, value: String?) {
            if (value == null) prefs.remove(key) else prefs[key] = value
        }
        put(ExportProfilePersistence.legacyProfilesKey, legacyProfiles)
        put(ExportProfilePersistence.legacyActiveKey, legacyActive)
        put(ExportProfilePersistence.profilesKey, envelope)
        put(ExportProfilePersistence.activeKey, envelopeActive)
        put(SharedSetupV2ProfilePersistence.scheduledProfileEntriesKey, schedules)
        put(SharedSetupV2ProfilePersistence.profileStateKey, sidecar)
        if (blocked == null) prefs.remove(SharedSetupV2ProfilePersistence.blockedProfileIdsKey)
        else prefs[SharedSetupV2ProfilePersistence.blockedProfileIdsKey] = blocked
    }

    companion object {
        fun read(prefs: Preferences) = RawProfileState(
            prefs[ExportProfilePersistence.legacyProfilesKey], prefs[ExportProfilePersistence.legacyActiveKey],
            prefs[ExportProfilePersistence.profilesKey], prefs[ExportProfilePersistence.activeKey],
            prefs[SharedSetupV2ProfilePersistence.scheduledProfileEntriesKey],
            prefs[SharedSetupV2ProfilePersistence.profileStateKey],
            prefs[SharedSetupV2ProfilePersistence.blockedProfileIdsKey],
        )
    }
}

private data class StoredSnapshot(
    val logical: SharedSetupV2LogicalProfileState,
    val raw: RawProfileState,
    val undoRaw: String?,
)

private data class EncodedLogicalProfileState(
    val profiles: String,
    val activeProfileId: String?,
    val scheduledProfileEntries: String,
    val profileState: String?,
    val blockedProfileIds: Set<String>,
)

/**
 * Shared persistence names and strict sidecar helpers used by the transaction and profile gates.
 * Existing profile/schedule repositories deliberately keep their shipped public APIs.
 */
internal object SharedSetupV2ProfilePersistence {
    val profilesKey = ExportProfilePersistence.legacyProfilesKey
    val activeProfileIdKey = ExportProfilePersistence.legacyActiveKey
    val scheduledProfileEntriesKey = stringPreferencesKey("scheduled_profile_entries")
    val profileStateKey = stringPreferencesKey("shared_setup_v2_profile_state")
    val blockedProfileIdsKey = stringSetPreferencesKey("shared_setup_v2_blocked_profile_ids")
    val undoKey = stringPreferencesKey("shared_setup_v2_undo")

    val json = Json {
        ignoreUnknownKeys = false
        encodeDefaults = true
        explicitNulls = true
        prettyPrint = false
    }
    val profileListSerializer = ListSerializer(ExportProfile.serializer())
    val scheduleListSerializer = ListSerializer(ScheduledProfileEntry.serializer())

    fun decodeProfileStateOrNull(raw: String?): SharedSetupV2StoredProfileState? {
        if (raw == null) return null
        require(raw.isNotBlank())
        require(raw.encodeToByteArray().size <= SHARED_SETUP_V2_PROFILE_STATE_MAX_BYTES)
        return json.decodeFromString(SharedSetupV2StoredProfileState.serializer(), raw).also(::validateProfileState)
    }

    fun encodeProfileState(state: SharedSetupV2StoredProfileState?): String? = state?.let {
        validateProfileState(it)
        json.encodeToString(SharedSetupV2StoredProfileState.serializer(), it).also { encoded ->
            require(encoded.encodeToByteArray().size <= SHARED_SETUP_V2_PROFILE_STATE_MAX_BYTES)
        }
    }

    fun sourceDestinationKind(raw: String?, profileId: String): String? =
        runCatching {
            decodeProfileStateOrNull(raw)
                ?.profiles
                ?.singleOrNull { it.profileId == profileId }
                ?.sourceProfile
                ?.destination
                ?.kind
        }.getOrNull()

    /**
     * The imported API endpoint URL retained in the bounded sidecar for one profile, normalized
     * through the same [APIExportEndpoint] gate the profile editor uses. The sidecar endpoint
     * hint is descriptive-only (queries never travel in it), so the reconstruction is exactly
     * the retained scheme, effective port, and path — never a derived or guessed identity.
     * Null for any non-API row, absent row, or unnormalizable reconstruction (fail closed).
     */
    fun retainedApiEndpointUrl(raw: String?, profileId: String): String? = runCatching {
        retainedApiEndpointUrl(decodeProfileStateOrNull(raw), profileId)
    }.getOrNull()

    /** Typed-state variant of [retainedApiEndpointUrl] for callers holding decoded state. */
    fun retainedApiEndpointUrl(
        state: SharedSetupV2StoredProfileState?,
        profileId: String,
    ): String? = runCatching {
        val endpoint = state
            ?.profiles
            ?.singleOrNull { it.profileId == profileId }
            ?.sourceProfile
            ?.destination
            ?.takeIf { it.kind == "api_endpoint" }
            ?.apiEndpoint
            ?: return null
        APIExportEndpoint.normalizedOrNull(
            URI(endpoint.scheme, null, endpoint.host, endpoint.port ?: -1, endpoint.path, null, null)
                .toASCIIString(),
        )
    }.getOrNull()

    private fun validateProfileState(state: SharedSetupV2StoredProfileState) {
        require(state.version == SHARED_SETUP_V2_PROFILE_STATE_VERSION)
        require(state.profiles.size <= ExportProfileRules.MAX_PROFILES)
        require(state.profiles.map { it.profileId }.distinct().size == state.profiles.size)
        state.profiles.forEach { row ->
            require(isCanonicalUuid(row.profileId))
            require(row.sourceBundleId == row.sourceProfile.bundleId)
            require(row.sourceBundleId.matches(SOURCE_BUNDLE_ID))
            require(row.unsupportedSemanticIds == row.unsupportedSemanticIds.sorted())
            require(row.unsupportedSemanticIds.distinct().size == row.unsupportedSemanticIds.size)
        }
    }

    fun isCanonicalUuid(value: String): Boolean = runCatching {
        UUID.fromString(value).toString() == value
    }.getOrDefault(false)

    private val SOURCE_BUNDLE_ID = Regex("profile-[0-9]{3}")
}

/**
 * One-edit Add/Replace materialization plus verified compare-and-set rollback and one-shot Undo.
 * This class never touches live settings, SAF grants, credential/header stores, schedulers, or
 * destination network state. A service adapter supplies only an already validated import plan.
 */
@Singleton
class SharedSetupV2ProfileTransaction private constructor(
    private val dataStore: DataStore<Preferences>,
    private val registry: SharedSetupMetricRegistry,
    private val nativeId: () -> String,
    private val nowEpochMillis: () -> Long,
    private val localZoneId: () -> ZoneId,
) {
    @Inject
    constructor(dataStore: DataStore<Preferences>) : this(
        dataStore = dataStore,
        registry = AndroidSharedSetupMetricRegistry(),
        nativeId = { UUID.randomUUID().toString() },
        nowEpochMillis = System::currentTimeMillis,
        localZoneId = ZoneId::systemDefault,
    )

    internal constructor(
        dataStore: DataStore<Preferences>,
        registry: SharedSetupMetricRegistry,
        nativeId: () -> String,
        nowEpochMillis: () -> Long,
        localZoneId: () -> ZoneId,
        @Suppress("UNUSED_PARAMETER") testing: Unit = Unit,
    ) : this(dataStore, registry, nativeId, nowEpochMillis, localZoneId)

    private val codec = SharedSetupV2Codec(registry)
    private val mapper = SharedSetupV2Mapper(registry)
    private val mutex = Mutex()

    suspend fun apply(
        plan: SharedSetupV2ImportPlan,
        selectedBundleIds: List<String>,
        mode: SharedSetupV2ProfileImportMode,
    ): Result<SharedSetupV2ProfileApplyResult> = mutex.withLock {
        kotlin.coroutines.coroutineContext.ensureActive()
        withContext(NonCancellable) {
            runCatching { applyLocked(plan, selectedBundleIds, mode) }
        }
    }

    suspend fun undo(): Result<Unit> = mutex.withLock {
        kotlin.coroutines.coroutineContext.ensureActive()
        withContext(NonCancellable) {
            runCatching { undoLocked() }
        }
    }

    suspend fun storedProfileState(): Result<SharedSetupV2StoredProfileState?> = runCatching {
        val snapshot = readStoredSnapshot()
        snapshot.logical.profileState
    }

    /** Read sidecar and blocked IDs from one strictly validated authoritative snapshot. */
    suspend fun pendingDestinationsByProfileId(): Result<Map<String, SharedSetupV2Destination>> = runCatching {
        val state = readStoredSnapshot().logical
        val rows = state.profileState?.profiles.orEmpty()
        val codec = SharedSetupV2Codec(registry)
        if (rows.any { codec.validatePreservedProfile(it.sourceProfile) != null }) {
            fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
        }
        rows
            .filter { it.profileId in state.blockedProfileIds }
            .associate { it.profileId to it.sourceProfile.destination }
    }

    suspend fun blockedProfileIds(): Set<String> =
        dataStore.data.first()[SharedSetupV2ProfilePersistence.blockedProfileIdsKey].orEmpty()

    private suspend fun applyLocked(
        plan: SharedSetupV2ImportPlan,
        selectedBundleIds: List<String>,
        mode: SharedSetupV2ProfileImportMode,
    ): SharedSetupV2ProfileApplyResult {
        val validatedPlan = validatePlan(plan)
        val selected = normalizeSelection(validatedPlan, selectedBundleIds)
        val before = readStoredSnapshot()
        val existing = before.logical

        if (
            mode == SharedSetupV2ProfileImportMode.ADD &&
            existing.profiles.size + selected.size > ExportProfileRules.MAX_PROFILES
        ) {
            fail(SharedSetupV2ProfileTransactionFailure.PROFILE_LIMIT_EXCEEDED)
        }

        val zone = runCatching { ZoneId.of(localZoneId().id) }
            .getOrElse { fail(SharedSetupV2ProfileTransactionFailure.INVALID_PLAN, it) }
        val now = nowEpochMillis()
        if (now < 0) fail(SharedSetupV2ProfileTransactionFailure.INVALID_PLAN)
        val generatedIds = selected.map { nativeId() }
        if (
            generatedIds.any { !SharedSetupV2ProfilePersistence.isCanonicalUuid(it) } ||
            generatedIds.distinct().size != generatedIds.size ||
            generatedIds.any { generated -> existing.profiles.any { it.id == generated } }
        ) {
            fail(SharedSetupV2ProfileTransactionFailure.INVALID_GENERATED_ID)
        }
        val generatedByBundle = selected.mapIndexed { index, profile ->
            profile.bundleId to generatedIds[index]
        }.toMap(LinkedHashMap())

        val iphoneCategoryNames = usesIphoneCategoryNames(existing.profiles)
        val importedProfiles = mutableListOf<ExportProfile>()
        selected.forEachIndexed { index, profilePlan ->
            val id = generatedIds[index]
            val name = if (mode == SharedSetupV2ProfileImportMode.ADD) {
                ExportProfileRules.uniquifyName(
                    profilePlan.name,
                    existing.profiles + importedProfiles,
                )
            } else {
                profilePlan.name
            }
            importedProfiles += materializeProfile(profilePlan, id, name, now, zone, iphoneCategoryNames)
        }

        val importedSchedules = selected.mapIndexedNotNull { index, profile ->
            materializeSchedule(
                plan = validatedPlan,
                profile = profile,
                nativeProfileId = generatedIds[index],
                zone = zone,
            )
        }
        val importedSidecarRows = selected.mapIndexed { index, profile ->
            SharedSetupV2StoredProfileStateRow(
                profileId = generatedIds[index],
                sourceBundleId = profile.bundleId,
                sourceProfile = profile.source,
                unsupportedSemanticIds = profile.unavailableMetricIds.sorted(),
            )
        }

        val candidateProfiles = when (mode) {
            SharedSetupV2ProfileImportMode.ADD -> existing.profiles + importedProfiles
            SharedSetupV2ProfileImportMode.REPLACE -> importedProfiles
        }
        val candidateSchedules = when (mode) {
            SharedSetupV2ProfileImportMode.ADD -> existing.scheduledProfileEntries + importedSchedules
            SharedSetupV2ProfileImportMode.REPLACE -> importedSchedules
        }
        val retainedSidecar = when (mode) {
            SharedSetupV2ProfileImportMode.ADD -> existing.profileState?.profiles.orEmpty()
            SharedSetupV2ProfileImportMode.REPLACE -> emptyList()
        }
        val candidateSidecar = SharedSetupV2StoredProfileState(
            profiles = retainedSidecar + importedSidecarRows,
        )
        val candidateBlocked = when (mode) {
            SharedSetupV2ProfileImportMode.ADD -> existing.blockedProfileIds.toSet() + generatedIds
            SharedSetupV2ProfileImportMode.REPLACE -> generatedIds.toSet()
        }
        val sourceActiveNativeId = generatedByBundle[validatedPlan.activeProfile]
        val candidateActive = when (mode) {
            SharedSetupV2ProfileImportMode.ADD -> existing.activeProfileId
                ?.takeIf { active -> existing.profiles.any { it.id == active } }
                ?: sourceActiveNativeId
                ?: generatedIds.first()
            SharedSetupV2ProfileImportMode.REPLACE -> sourceActiveNativeId ?: generatedIds.first()
        }
        val candidate = SharedSetupV2LogicalProfileState(
            profiles = candidateProfiles,
            activeProfileId = candidateActive,
            scheduledProfileEntries = candidateSchedules,
            profileState = candidateSidecar,
            blockedProfileIds = candidateBlocked.sorted(),
        )
        validateLogicalState(candidate)

        // Encode every candidate component and the complete previous-state Undo before mutation.
        val encodedCandidate = encodeLogicalState(candidate)
        val usesEnvelope = before.raw.envelope != null
        val authoritativeRaw = before.raw.envelope ?: before.raw.legacyProfiles
        val profilesRaw = if (mode == SharedSetupV2ProfileImportMode.ADD && authoritativeRaw != null) {
            ExportProfilePersistence.appendRecords(authoritativeRaw,
                ExportProfilePersistence.encode(importedProfiles, false))
        } else ExportProfilePersistence.encode(candidate.profiles, usesEnvelope)
        val candidateRaw = before.raw.copy(
            legacyProfiles = if (usesEnvelope) before.raw.legacyProfiles else profilesRaw,
            legacyActive = if (usesEnvelope) before.raw.legacyActive else candidate.activeProfileId,
            envelope = if (usesEnvelope) profilesRaw else null,
            envelopeActive = if (usesEnvelope) candidate.activeProfileId else before.raw.envelopeActive,
            schedules = if (mode == SharedSetupV2ProfileImportMode.ADD) {
                if (importedSchedules.isEmpty()) before.raw.schedules
                else before.raw.schedules?.let { raw ->
                    ExportProfilePersistence.appendRecords(raw, SharedSetupV2ProfilePersistence.json.encodeToString(
                        SharedSetupV2ProfilePersistence.scheduleListSerializer, importedSchedules))
                } ?: encodedCandidate.scheduledProfileEntries
            } else encodedCandidate.scheduledProfileEntries,
            sidecar = encodedCandidate.profileState,
            blocked = encodedCandidate.blockedProfileIds.takeIf { it.isNotEmpty() },
        )
        val undoRaw = encodeUndo(before.raw)
        before.undoRaw?.let { priorUndo ->
            if (priorUndo.encodeToByteArray().size > SHARED_SETUP_V2_UNDO_MAX_BYTES) {
                fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
            }
        }

        commitVerified(
            before = before,
            candidate = candidateRaw,
            undo = undoRaw,
            failure = SharedSetupV2ProfileTransactionFailure.COMMIT_VERIFICATION_FAILED,
        )

        return SharedSetupV2ProfileApplyResult(
            mode = mode,
            selectedBundleIds = selected.map { it.bundleId },
            nativeProfileIdsByBundleId = generatedByBundle,
            activeProfileId = candidateActive,
        )
    }

    private suspend fun undoLocked() {
        val before = readStoredSnapshot()
        val undoRaw = before.undoRaw ?: fail(SharedSetupV2ProfileTransactionFailure.NO_UNDO)
        val undo = decodeUndo(undoRaw)
        val restored = when (undo.version) {
            1 -> {
                // Old local Undo had logical state only. Restore its documented representation,
                // removing a later lazy envelope so it cannot mask the restored legacy state.
                val logical = undo.previous ?: fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
                if (logical.profiles.any { it.target == ExportTarget.GOOGLE_DRIVE || it.destinationId != null }) {
                    // This format predates Drive and cannot safely express its authority.
                    fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
                }
                val encoded = encodeLogicalState(logical)
                RawProfileState(encoded.profiles, encoded.activeProfileId, null, null,
                    encoded.scheduledProfileEntries, encoded.profileState,
                    encoded.blockedProfileIds.takeIf { it.isNotEmpty() })
            }
            SHARED_SETUP_V2_UNDO_VERSION -> undo.raw
                ?: fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
            else -> fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
        }
        // Do not write even a restorable raw snapshot unless its authority can be proven.
        decodeLogicalState(mutablePreferencesOf().also(restored::write))
        commitVerified(before, restored, null, SharedSetupV2ProfileTransactionFailure.UNDO_VERIFICATION_FAILED)
    }

    /** One atomic edit, byte/absence-exact readback, and raw CAS recovery on any failure. */
    private suspend fun commitVerified(
        before: StoredSnapshot,
        candidate: RawProfileState,
        undo: String?,
        failure: SharedSetupV2ProfileTransactionFailure,
    ) {
        val writeResult = runCatching {
            var wrote = false
            dataStore.edit { prefs ->
                if (RawProfileState.read(prefs) != before.raw ||
                    prefs[SharedSetupV2ProfilePersistence.undoKey] != before.undoRaw) return@edit
                // A strict authority check is repeated in the edit, before any mutation.
                decodeLogicalState(prefs)
                candidate.write(prefs)
                if (undo == null) prefs.remove(SharedSetupV2ProfilePersistence.undoKey)
                else prefs[SharedSetupV2ProfilePersistence.undoKey] = undo
                wrote = true
            }
            wrote
        }
        if (writeResult.getOrDefault(false) && matchesStored(candidate, undo)) return
        if (matchesStored(before.raw, before.undoRaw)) fail(failure, writeResult.exceptionOrNull())
        val recovered = runCatching {
            dataStore.edit { prefs ->
                if (RawProfileState.read(prefs) != candidate ||
                    prefs[SharedSetupV2ProfilePersistence.undoKey] != undo) return@edit
                before.raw.write(prefs)
                if (before.undoRaw == null) prefs.remove(SharedSetupV2ProfilePersistence.undoKey)
                else prefs[SharedSetupV2ProfilePersistence.undoKey] = before.undoRaw
            }
            matchesStored(before.raw, before.undoRaw)
        }.getOrDefault(false)
        if (!recovered) fail(SharedSetupV2ProfileTransactionFailure.ROLLBACK_NOT_VERIFIED)
        fail(failure, writeResult.exceptionOrNull())
    }

    private fun validatePlan(plan: SharedSetupV2ImportPlan): SharedSetupV2ImportPlan {
        val recalculated = runCatching {
            codec.encode(plan.source)
            mapper.planImport(plan.source)
        }.getOrElse { fail(SharedSetupV2ProfileTransactionFailure.INVALID_PLAN, it) }
        if (recalculated != plan) fail(SharedSetupV2ProfileTransactionFailure.INVALID_PLAN)
        return recalculated
    }

    private fun normalizeSelection(
        plan: SharedSetupV2ImportPlan,
        selectedBundleIds: List<String>,
    ): List<SharedSetupV2ProfileImportPlan> {
        if (
            selectedBundleIds.isEmpty() ||
            selectedBundleIds.any { it.isBlank() || it != it.trim() } ||
            selectedBundleIds.distinct().size != selectedBundleIds.size
        ) {
            fail(SharedSetupV2ProfileTransactionFailure.INVALID_SELECTION)
        }
        val rowsById = plan.profiles.groupBy { it.bundleId }
        if (rowsById.values.any { it.size != 1 }) {
            fail(SharedSetupV2ProfileTransactionFailure.INVALID_PLAN)
        }
        if (selectedBundleIds.any { rowsById[it]?.size != 1 }) {
            fail(SharedSetupV2ProfileTransactionFailure.INVALID_SELECTION)
        }
        val selected = selectedBundleIds.toSet()
        return plan.profiles.filter { it.bundleId in selected }.also {
            if (it.size != selectedBundleIds.size) {
                fail(SharedSetupV2ProfileTransactionFailure.INVALID_SELECTION)
            }
        }
    }

    /**
     * An import follows the entry folders this install already writes, so it never starts a second
     * folder for a category. Only new installs have the flag on; one profile with it is enough,
     * because the managed clinic profile is built without it.
     */
    private fun usesIphoneCategoryNames(existing: List<ExportProfile>): Boolean =
        existing.isEmpty() || existing.any { profile ->
            AndroidExportSettingsSnapshotCodec.decodeOrNull(profile.settingsSnapshotJson)
                ?.individualTracking?.iphoneCategoryNames == true
        }

    private fun materializeProfile(
        plan: SharedSetupV2ProfileImportPlan,
        profileId: String,
        name: String,
        now: Long,
        zone: ZoneId,
        iphoneCategoryNames: Boolean,
    ): ExportProfile {
        val source = plan.source
        val baseline = ExportSettings()
        val android = source.platformExtensions.android?.export
        val supportedSelections = plan.supportedMetricIds.map { semanticId ->
            registry.bySemanticId[semanticId]?.androidSelectionId
                ?: fail(SharedSetupV2ProfileTransactionFailure.INVALID_PLAN)
        }.toSortedSet()
        val individualConfigs = source.individualEntries.metrics.entries
            .mapNotNull { (semanticId, row) ->
                registry.bySemanticId[semanticId]?.androidSelectionId?.let { selectionId ->
                    selectionId to MetricTrackingConfig(
                        trackIndividually = row.enabled,
                        customFolder = row.customFolder,
                    )
                }
            }
            .toMap(java.util.TreeMap())
        val presentation = source.presentation
        val frontmatter = presentation.frontmatter
        val markdown = presentation.markdown
        val baselineMarkdown = baseline.formatCustomization.markdownTemplate
        val materializedMarkdown = if (templateIsExactlySupported(markdown)) {
            MarkdownTemplateConfig(
                style = MarkdownTemplateStyle.valueOf(markdown.style.uppercase()),
                customTemplate = markdown.customText,
                sectionHeaderLevel = markdown.headerLevel,
                useEmoji = markdown.useEmoji,
                includeSummary = markdown.includeSummary,
                bulletStyle = BulletStyle.valueOf(markdown.bulletStyle.uppercase()),
            )
        } else {
            // Preserve supported presentation knobs, but never install or execute an unresolved
            // custom template. The complete source text remains only in the bounded sidecar.
            baselineMarkdown.copy(
                sectionHeaderLevel = markdown.headerLevel,
                useEmoji = markdown.useEmoji,
                includeSummary = markdown.includeSummary,
                bulletStyle = BulletStyle.valueOf(markdown.bulletStyle.uppercase()),
            )
        }
        val selectedFormats = source.export.formats.map(::formatFromWire).toSet()
        val legacyPrimary = android?.legacyPrimaryFormat?.let(::formatFromWire)
            ?: selectedFormats.firstOrNull()
            ?: baseline.exportFormat
        val compatibilityProfile = when (android?.compatibilityProfile) {
            "analytical_v5" -> CompatibilitySchemaProfile.ANDROID_ANALYTICAL_V5
            else -> CompatibilitySchemaProfile.IOS_V4_FROZEN
        }
        val settings = baseline.copy(
            exportMode = when (android?.mode) {
                "raw_snapshot" -> ExportMode.RAW_SNAPSHOT
                else -> ExportMode.COMPATIBILITY
            },
            rawSnapshot = android?.rawSnapshot?.let { raw ->
                RawSnapshotSettings(
                    format = if (raw.format == "json") RawExportFormat.JSON else RawExportFormat.NDJSON,
                    scope = if (raw.scope == "all_authorized_supported_data") {
                        RawSnapshotScope.ALL_AUTHORIZED_SUPPORTED_DATA
                    } else {
                        RawSnapshotScope.SELECTED_RECORD_TYPES
                    },
                    includeExerciseRoutes = raw.includeExerciseRoutes,
                    pageSize = raw.pageSize,
                )
            } ?: baseline.rawSnapshot,
            dataTypes = android?.legacyDataTypes?.toNative() ?: baseline.dataTypes,
            exportFormat = legacyPrimary,
            exportFormats = selectedFormats,
            includeMetadata = source.export.includeMetadata,
            groupByCategory = source.export.groupByCategory,
            filenameFormat = source.export.filenameTemplate,
            // Shared Setup v2 has no prefix field; like Apple, an imported profile starts without one.
            filenamePrefix = "",
            folderStructure = source.export.folderTemplate,
            organizeFormatsIntoFolders = source.platformExtensions.apple?.export?.organizeFormatsIntoFolders
                ?: baseline.organizeFormatsIntoFolders,
            includeDataDictionary = source.platformExtensions.apple?.export?.includeDataDictionary
                ?: baseline.includeDataDictionary,
            archiveExportFiles = source.platformExtensions.apple?.export?.archiveFiles
                ?: baseline.archiveExportFiles,
            generateRangeSummary = source.platformExtensions.apple?.export?.generateRangeSummary
                ?: baseline.generateRangeSummary,
            summaryOnlyExport = source.platformExtensions.apple?.export?.summaryOnly
                ?: baseline.summaryOnlyExport,
            writeMode = WriteMode.valueOf(source.export.writeMode.uppercase()),
            formatCustomization = FormatCustomization(
                dateFormat = DateFormatPreference.valueOf(presentation.dateFormat.uppercase()),
                timeFormat = TimeFormatPreference.valueOf(presentation.timeFormat.uppercase()),
                unitPreference = if (presentation.units == "imperial") UnitPreference.IMPERIAL else UnitPreference.METRIC,
                includeLegacyAndroidAliases = android?.includeLegacyAliases ?: false,
                includeAndroidNativeFields = android?.includeAndroidNativeFields ?: false,
                compatibilitySchemaProfile = compatibilityProfile,
                frontmatterConfig = FrontmatterConfiguration(
                    fields = frontmatter.fields.map { field ->
                        CustomFrontmatterField(
                            originalKey = field.sourceKey,
                            customKey = field.outputKey,
                            isEnabled = field.enabled,
                        )
                    },
                    customFields = frontmatter.customValues.toSortedMap(),
                    placeholderFields = frontmatter.placeholders.toList(),
                    includeDate = frontmatter.includeDate,
                    includeType = frontmatter.includeType,
                    customDateKey = frontmatter.dateKey,
                    customTypeKey = frontmatter.typeKey,
                    customTypeValue = frontmatter.typeValue,
                    keyStyle = if (frontmatter.keyStyle == "camel_case") {
                        FrontmatterKeyStyle.CAMEL_CASE
                    } else {
                        FrontmatterKeyStyle.SNAKE_CASE
                    },
                ),
                markdownTemplate = materializedMarkdown,
            ),
            metricSelection = MetricSelectionState(supportedSelections),
            dailyNoteInjection = DailyNoteInjectionSettings(
                enabled = source.dailyNotes.enabled,
                folderPath = source.dailyNotes.folder,
                filenamePattern = source.dailyNotes.filenameTemplate,
                createIfMissing = source.dailyNotes.createIfMissing,
                injectMarkdownSections = source.dailyNotes.injectSections,
                dailyNotesOnly = source.platformExtensions.apple?.dailyNotes?.only == true,
            ),
            individualTracking = IndividualTrackingSettings(
                globalEnabled = source.individualEntries.enabled,
                enabledMetrics = individualConfigs.filterValues { it.trackIndividually }.keys,
                metricConfigs = individualConfigs,
                entriesFolder = source.individualEntries.entriesFolder,
                organizeByCategory = source.individualEntries.organizeByCategory,
                filenameTemplate = source.individualEntries.filenameTemplate,
                iphoneNaming = true,
                iphoneCategoryNames = iphoneCategoryNames,
            ),
            includeGranularData = source.export.compatibilityDetail == "selected_time_series",
            // Destination intent is carried by ExportProfile + sidecar. The snapshot remains an
            // inert folder-scoped value so no sender endpoint fingerprint or local API binding is
            // fabricated. A later credential-safe API rebind replaces this local snapshot.
            exportTarget = ExportTarget.DEVICE_FOLDER,
            scheduledExportTarget = ExportTarget.DEVICE_FOLDER,
            apiEndpointUrl = "",
            subfolder = android?.subfolder ?: baseline.subfolder,
            folderOrganization = android?.folderOrganization?.let {
                FolderOrganization.valueOf(it.uppercase())
            } ?: baseline.folderOrganization,
            scheduleEnabled = false,
            pendingScheduledRetryDates = emptyList(),
            pendingScheduledExportRequests = emptyList(),
            executionEnginePin = null,
            executionEngineAuthorityIsFrozen = false,
        )
        val snapshot = AndroidExportSettingsSnapshot.capture(settings, pin = null, zone = zone)
        val target = if (source.destination.kind == "api_endpoint") {
            ExportTarget.API_ENDPOINT
        } else {
            ExportTarget.DEVICE_FOLDER
        }
        return ExportProfile(
            id = profileId,
            name = name,
            settingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(snapshot),
            target = target,
            apiEndpointUrl = null,
            folderUri = null,
            folderDisplayName = null,
            isMigrationDefault = false,
            createdAtEpochMillis = now,
            updatedAtEpochMillis = now,
        )
    }

    private fun materializeSchedule(
        plan: SharedSetupV2ImportPlan,
        profile: SharedSetupV2ProfileImportPlan,
        nativeProfileId: String,
        zone: ZoneId,
    ): ScheduledProfileEntry? {
        val source = profile.scheduleIntent?.source ?: return null
        if (profile.source.destination.kind !in setOf("device_folder", "api_endpoint")) return null
        if (source.lookbackDays !in 1..30) return null
        return ScheduledProfileEntry(
            profileId = nativeProfileId,
            isEnabled = false,
            anchorEpochDay = LocalDate.parse(source.cadence.anchorDate).toEpochDay(),
            weekdayIso = source.weekday,
            hour = source.localTime.hour,
            minute = source.localTime.minute,
            cadenceValue = source.cadence.value,
            cadenceUnit = when (source.cadence.unit) {
                "days" -> ScheduledProfileCadenceUnit.DAY
                "weeks" -> ScheduledProfileCadenceUnit.WEEK
                else -> ScheduledProfileCadenceUnit.MONTH
            },
            dateWindow = ScheduledProfileDateWindow.PAST_COMPLETE_DAYS,
            lookbackDays = source.lookbackDays,
            zoneId = zone.id,
            lastSuccessEpochMillis = null,
            lastRefreshSuccessEpochMillis = null,
            pendingExports = emptyList(),
        )
    }

    private fun templateIsExactlySupported(markdown: SharedSetupV2Markdown): Boolean {
        if (markdown.style != "custom") return true
        if (SharedSetupTemplateSyntax.templateSyntaxProblem(markdown.customText) != null) return false
        return Regex("\\{\\{([#/]?)([A-Za-z0-9_]+)\\}\\}")
            .findAll(markdown.customText)
            .none { match ->
                val marker = match.groupValues[1]
                val name = match.groupValues[2]
                if (marker.isEmpty()) name !in ANDROID_TEMPLATE_TOKENS else name !in ANDROID_TEMPLATE_SECTIONS
            }
    }

    private fun SharedSetupV2AndroidLegacyDataTypes.toNative(): DataTypeSelection = DataTypeSelection(
        sleep = sleep,
        activity = activity,
        heart = heart,
        vitals = vitals,
        body = body,
        nutrition = nutrition,
        mobility = mobility,
        reproductiveHealth = reproductiveHealth,
        mindfulness = mindfulness,
        workouts = workouts,
        plannedWorkouts = plannedWorkouts,
        medicalResources = medicalResources,
    )

    private fun formatFromWire(value: String): ExportFormat = when (value) {
        "markdown" -> ExportFormat.MARKDOWN
        "obsidian_bases" -> ExportFormat.OBSIDIAN_BASES
        "json" -> ExportFormat.JSON
        else -> ExportFormat.CSV
    }

    private suspend fun readStoredSnapshot(): StoredSnapshot = try {
        val preferences = dataStore.data.first()
        StoredSnapshot(
            logical = decodeLogicalState(preferences),
            raw = RawProfileState.read(preferences),
            undoRaw = preferences[SharedSetupV2ProfilePersistence.undoKey],
        )
    } catch (error: SharedSetupV2ProfileTransactionException) {
        throw error
    } catch (error: Throwable) {
        fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE, error)
    }

    private fun decodeLogicalState(preferences: Preferences): SharedSetupV2LogicalProfileState = try {
        val profiles = ExportProfilePersistence.requireTransactionProfiles(preferences)
        val schedulesRaw = preferences[SharedSetupV2ProfilePersistence.scheduledProfileEntriesKey]
        val state = SharedSetupV2LogicalProfileState(
            profiles = profiles,
            activeProfileId = ExportProfilePersistence.activeId(preferences),
            scheduledProfileEntries = if (schedulesRaw == null) {
                emptyList()
            } else {
                SharedSetupV2ProfilePersistence.json.decodeFromString(
                    SharedSetupV2ProfilePersistence.scheduleListSerializer,
                    schedulesRaw,
                )
            },
            profileState = SharedSetupV2ProfilePersistence.decodeProfileStateOrNull(
                preferences[SharedSetupV2ProfilePersistence.profileStateKey],
            ),
            blockedProfileIds = preferences[SharedSetupV2ProfilePersistence.blockedProfileIdsKey]
                .orEmpty()
                .sorted(),
        )
        validateLogicalState(state)
        state
    } catch (error: SharedSetupV2ProfileTransactionException) {
        throw error
    } catch (error: Throwable) {
        fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE, error)
    }

    private fun validateLogicalState(state: SharedSetupV2LogicalProfileState) {
        if (state.profiles.size > ExportProfileRules.MAX_PROFILES) {
            fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
        }
        if (
            state.profiles.any { !ExportProfileRules.isValidName(it.name) || it.id.isBlank() } ||
            state.profiles.map { it.id }.distinct().size != state.profiles.size ||
            state.profiles.map { it.name.trim().lowercase() }.distinct().size != state.profiles.size
        ) {
            fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
        }
        val profileIds = state.profiles.map { it.id }
        val sidecarRows = state.profileState?.profiles.orEmpty()
        val sidecarIds = sidecarRows.map { it.profileId }
        if (
            sidecarIds.any { it !in profileIds } ||
            sidecarIds.map(profileIds::indexOf) != sidecarIds.map(profileIds::indexOf).sorted() ||
            state.blockedProfileIds.any { it !in sidecarIds }
        ) {
            fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
        }
    }

    private fun encodeLogicalState(state: SharedSetupV2LogicalProfileState): EncodedLogicalProfileState = try {
        validateLogicalState(state)
        EncodedLogicalProfileState(
            profiles = SharedSetupV2ProfilePersistence.json.encodeToString(
                SharedSetupV2ProfilePersistence.profileListSerializer,
                state.profiles,
            ),
            activeProfileId = state.activeProfileId,
            scheduledProfileEntries = SharedSetupV2ProfilePersistence.json.encodeToString(
                SharedSetupV2ProfilePersistence.scheduleListSerializer,
                state.scheduledProfileEntries,
            ),
            profileState = SharedSetupV2ProfilePersistence.encodeProfileState(state.profileState),
            blockedProfileIds = state.blockedProfileIds.toSet(),
        )
    } catch (error: SharedSetupV2ProfileTransactionException) {
        throw error
    } catch (error: Throwable) {
        val reason = if (error is IllegalArgumentException && error.message?.contains("4 MiB") == true) {
            SharedSetupV2ProfileTransactionFailure.SIDECAR_LIMIT_EXCEEDED
        } else if (state.profileState != null) {
            SharedSetupV2ProfileTransactionFailure.SIDECAR_LIMIT_EXCEEDED
        } else {
            SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE
        }
        fail(reason, error)
    }

    private fun encodeUndo(previous: RawProfileState): String = try {
        SharedSetupV2ProfilePersistence.json.encodeToString(
            SharedSetupV2UndoPayload.serializer(),
            SharedSetupV2UndoPayload(raw = previous),
        ).also { encoded ->
            if (encoded.encodeToByteArray().size > SHARED_SETUP_V2_UNDO_MAX_BYTES) {
                fail(SharedSetupV2ProfileTransactionFailure.UNDO_LIMIT_EXCEEDED)
            }
        }
    } catch (error: SharedSetupV2ProfileTransactionException) {
        throw error
    } catch (error: Throwable) {
        fail(SharedSetupV2ProfileTransactionFailure.UNDO_LIMIT_EXCEEDED, error)
    }

    private fun decodeUndo(raw: String): SharedSetupV2UndoPayload {
        if (raw.encodeToByteArray().size > SHARED_SETUP_V2_UNDO_MAX_BYTES) {
            fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
        }
        return runCatching {
            SharedSetupV2ProfilePersistence.json.decodeFromString(SharedSetupV2UndoPayload.serializer(), raw)
        }.getOrElse { fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE, it) }.also {
            if (it.version !in setOf(1, SHARED_SETUP_V2_UNDO_VERSION) ||
                (it.version == 1 && (it.previous == null || it.raw != null)) ||
                (it.version == SHARED_SETUP_V2_UNDO_VERSION && (it.raw == null || it.previous != null))) {
                fail(SharedSetupV2ProfileTransactionFailure.INVALID_STORED_STATE)
            }
        }
    }

    private suspend fun matchesStored(
        expected: RawProfileState,
        expectedUndoRaw: String?,
    ): Boolean = runCatching { readStoredSnapshot() }
        .getOrNull()
        ?.let { it.raw == expected && it.undoRaw == expectedUndoRaw }
        ?: false

    private fun fail(
        reason: SharedSetupV2ProfileTransactionFailure,
        cause: Throwable? = null,
    ): Nothing = throw SharedSetupV2ProfileTransactionException(reason, cause)

    private companion object {
        val ANDROID_TEMPLATE_TOKENS = setOf(
            "date",
            "metrics",
            "sleep_metrics",
            "activity_metrics",
            "heart_metrics",
            "vitals_metrics",
            "body_metrics",
            "nutrition_metrics",
            "mobility_metrics",
            "reproductive_health_metrics",
            "mindfulness_metrics",
            "planned_workout_list",
            "medical_resources_metrics",
            "workout_list",
        )
        val ANDROID_TEMPLATE_SECTIONS = setOf(
            "sleep",
            "activity",
            "heart",
            "vitals",
            "body",
            "nutrition",
            "mobility",
            "reproductive_health",
            "mindfulness",
            "workouts",
            "planned_workouts",
            "medical_resources",
        )
    }
}

const val SHARED_SETUP_V2_PROFILE_STATE_VERSION: Int = 1
const val SHARED_SETUP_V2_UNDO_VERSION: Int = 2
const val SHARED_SETUP_V2_PROFILE_STATE_MAX_BYTES: Int = 4 * 1024 * 1024
const val SHARED_SETUP_V2_UNDO_MAX_BYTES: Int = 8 * 1024 * 1024
