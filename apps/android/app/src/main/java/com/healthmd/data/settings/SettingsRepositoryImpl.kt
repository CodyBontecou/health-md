package com.healthmd.data.settings

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import com.healthmd.domain.billing.FreemiumPolicy
import com.healthmd.domain.export.ReviewPromptState
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePinCodec
import com.healthmd.domain.model.CompatibilitySchemaProfile
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FormatCustomization
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.repository.SettingsRepository
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import com.healthmd.domain.model.IndividualTrackingSettings
import java.time.LocalDate

class SettingsRepositoryImpl(
    private val dataStore: DataStore<Preferences>,
    private val context: Context,
) : SettingsRepository {

    private val json = Json { ignoreUnknownKeys = true }

    private object Keys {
        val EXPORT_SETTINGS = stringPreferencesKey("export_settings")

        val PREVENT_ACCIDENTAL_CHANGES = ConfigurationProtectionPersistence.enabledKey
        val SLEEP_DAY_ATTRIBUTION = stringPreferencesKey("sleep_day_attribution")
        val EXPORT_FOLDER_URI = stringPreferencesKey("export_folder_uri")
        val FREE_EXPORTS_USED = intPreferencesKey("free_exports_used")
        val LEGACY_FREE_EXPORTS_REMAINING = intPreferencesKey("free_exports_remaining")
        val DIRECT_ACCOUNTED_JOB_IDS = stringSetPreferencesKey("direct_accounted_job_ids")
        val IS_PURCHASED = booleanPreferencesKey("is_purchased")
        val HAS_COMPLETED_ONBOARDING = booleanPreferencesKey("has_completed_onboarding")
        val SETUP_EXPORT_USED = booleanPreferencesKey("setup_export_used")
        val DIRECT_SUCCESSFUL_OPERATION_IDS = stringSetPreferencesKey("direct_successful_operation_ids")
        val SUCCESSFUL_EXPORT_COUNT = intPreferencesKey("successful_export_count")
        val LAST_REVIEW_ATTEMPT_EPOCH_MILLIS = longPreferencesKey("last_review_attempt_epoch_millis")
        val LAST_REVIEW_ATTEMPT_VERSION_CODE = longPreferencesKey("last_review_attempt_version_code")
        val LAST_REVIEW_FAILURE_EPOCH_MILLIS = longPreferencesKey("last_review_failure_epoch_millis")
        val REVIEW_SUCCESS_DAY_COUNT = intPreferencesKey("review_success_day_count")
        val REVIEW_LAST_SUCCESS_EPOCH_DAY = longPreferencesKey("review_last_success_epoch_day")
        val LEGACY_HAS_REQUESTED_REVIEW = booleanPreferencesKey("has_requested_review")
        val SCHEDULED_REVIEW_MOMENT_PENDING = booleanPreferencesKey("scheduled_review_moment_pending")
        val FIRST_HEALTH_PERMISSION_GRANT_DATE = stringPreferencesKey("first_health_permission_grant_date")
        val SELECTED_HEALTH_PROVIDER_ID = stringPreferencesKey("selected_health_provider_id")
        val CONNECTED_HEALTH_PROVIDER_IDS = stringSetPreferencesKey("connected_health_provider_ids")
        val LAST_PRESENTED_RELEASE_VERSION = stringPreferencesKey("last_presented_release_version")
    }

    override val exportSettings: Flow<ExportSettings> = dataStore.data.map { prefs ->
        prefs[Keys.EXPORT_SETTINGS]?.let { jsonStr ->
            try {
                decodePersistedExportSettings(jsonStr)
            } catch (_: Exception) {
                ExportSettings()
            }
        } ?: unsavedExportSettings(prefs)
    }

    /**
     * Settings nobody has saved yet. A new install saves them on its first launch, so finished setup or
     * a chosen folder without them means the app was used before: an update must not add files there.
     */
    private fun unsavedExportSettings(prefs: Preferences): ExportSettings {
        val usedBefore = prefs[Keys.HAS_COMPLETED_ONBOARDING] == true || prefs[Keys.EXPORT_FOLDER_URI] != null
        return ExportSettings.newInstallDefaults().run {
            if (usedBefore) copy(includeDataDictionary = false) else this
        }
    }

    override suspend fun updateExportSettings(settings: ExportSettings) {
        dataStore.edit { prefs ->
            prefs[Keys.EXPORT_SETTINGS] = json.encodeToString(ExportSettings.serializer(), settings.normalized())
        }
    }

    override suspend fun getExportSettings(): ExportSettings =
        exportSettings.first()

    override suspend fun updateExportSettingsAtomically(
        transform: (ExportSettings) -> ExportSettings,
    ): ExportSettings {
        var updated: ExportSettings? = null
        dataStore.edit { prefs ->
            val next = transform(storedExportSettings(prefs)).normalized()
            prefs[Keys.EXPORT_SETTINGS] = json.encodeToString(ExportSettings.serializer(), next)
            updated = next
        }
        return checkNotNull(updated) { "Export settings atomic update did not commit." }
    }

    private fun storedExportSettings(prefs: Preferences): ExportSettings {
        val raw = prefs[Keys.EXPORT_SETTINGS] ?: return unsavedExportSettings(prefs).normalized()
        return runCatching { decodePersistedExportSettings(raw).normalized() }.getOrElse {
            // Unreadable settings still mean an existing install: keep its category folders and files.
            val defaults = ExportSettings.newInstallDefaults().normalized()
            defaults.copy(
                individualTracking = defaults.individualTracking.copy(iphoneCategoryNames = false),
                includeDataDictionary = false,
            )
        }
    }

    override val preventAccidentalChanges: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[Keys.PREVENT_ACCIDENTAL_CHANGES] ?: false
    }

    override suspend fun setPreventAccidentalChanges(enabled: Boolean) {
        dataStore.edit { prefs ->
            prefs[Keys.PREVENT_ACCIDENTAL_CHANGES] = enabled
        }
    }

    override val sleepDayAttribution: Flow<SleepDayAttribution> = dataStore.data.map { prefs ->
        SleepDayAttribution.fromWireValue(prefs[Keys.SLEEP_DAY_ATTRIBUTION])
    }

    override suspend fun getSleepDayAttribution(): SleepDayAttribution =
        sleepDayAttribution.first()

    override suspend fun setSleepDayAttribution(mode: SleepDayAttribution) {
        dataStore.edit { prefs ->
            prefs[Keys.SLEEP_DAY_ATTRIBUTION] = mode.wireValue
        }
    }
    override val exportFolderUri: Flow<String?> = dataStore.data.map { prefs ->
        prefs[Keys.EXPORT_FOLDER_URI]
    }

    override suspend fun saveExportFolderUri(uri: String) {
        dataStore.edit { prefs ->
            prefs[Keys.EXPORT_FOLDER_URI] = uri
        }
    }

    override suspend fun getExportFolderUri(): String? =
        exportFolderUri.first()

    override val freeExportsUsed: Flow<Int> = dataStore.data.map { prefs ->
        prefs.freeExportsUsedValue()
    }

    override val freeExportsRemaining: Flow<Int> = freeExportsUsed.map { used ->
        FreemiumPolicy.remainingExports(used)
    }

    override suspend fun recordFreeExportUse() {
        dataStore.edit { prefs ->
            val next = FreemiumPolicy.sanitizedUsedCount(prefs.freeExportsUsedValue() + 1)
            prefs[Keys.FREE_EXPORTS_USED] = next
            prefs.remove(Keys.LEGACY_FREE_EXPORTS_REMAINING)
        }
    }

    override suspend fun recordFreeExportUseOnce(reservationId: String): Boolean {
        require(reservationId.isNotBlank())
        var recorded = false
        dataStore.edit { prefs ->
            val accounted = prefs[Keys.DIRECT_ACCOUNTED_JOB_IDS].orEmpty()
            if (reservationId !in accounted) {
                val next = FreemiumPolicy.sanitizedUsedCount(prefs.freeExportsUsedValue() + 1)
                prefs[Keys.FREE_EXPORTS_USED] = next
                prefs[Keys.DIRECT_ACCOUNTED_JOB_IDS] = accounted + reservationId
                prefs.remove(Keys.LEGACY_FREE_EXPORTS_REMAINING)
                recorded = true
            }
        }
        return recorded
    }

    override val setupExportAvailable: Flow<Boolean> = dataStore.data.map { it.isSetupExportAvailable() }

    override suspend fun recordSetupExportUse() {
        dataStore.edit { prefs ->
            if (prefs.isSetupExportAvailable()) {
                prefs[Keys.SETUP_EXPORT_USED] = true
            } else {
                prefs[Keys.FREE_EXPORTS_USED] = FreemiumPolicy.sanitizedUsedCount(prefs.freeExportsUsedValue() + 1)
                prefs.remove(Keys.LEGACY_FREE_EXPORTS_REMAINING)
            }
        }
    }

    private fun Preferences.isSetupExportAvailable(): Boolean = FreemiumPolicy.isSetupExportAvailable(
        setupExportUsed = this[Keys.SETUP_EXPORT_USED] == true,
        hasCompletedSetup = this[Keys.HAS_COMPLETED_ONBOARDING] == true,
        freeExportsUsed = freeExportsUsedValue(),
    )

    override suspend fun decrementFreeExports() {
        recordFreeExportUse()
    }

    override suspend fun resetFreeExports() {
        dataStore.edit { prefs ->
            prefs[Keys.FREE_EXPORTS_USED] = 0
            prefs.remove(Keys.SETUP_EXPORT_USED)
            prefs.remove(Keys.DIRECT_ACCOUNTED_JOB_IDS)
            prefs.remove(Keys.LEGACY_FREE_EXPORTS_REMAINING)
        }
    }

    override suspend fun getFreeExportsUsed(): Int =
        freeExportsUsed.first()

    override suspend fun getFreeExportsRemaining(): Int =
        freeExportsRemaining.first()

    private fun Preferences.freeExportsUsedValue(): Int = resolveFreeExportsUsed(
        currentUsed = this[Keys.FREE_EXPORTS_USED],
        legacyRemaining = this[Keys.LEGACY_FREE_EXPORTS_REMAINING],
    )

    override val isPurchased: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[Keys.IS_PURCHASED] ?: isLegacyInstall()
    }

    private fun isLegacyInstall(): Boolean = runCatching {
        val packageInfo = context.packageManager.getPackageInfo(context.packageName, 0)
        FreemiumPolicy.isLegacyUnlock(packageInfo.firstInstallTime)
    }.getOrDefault(false)

    override suspend fun setPurchased(purchased: Boolean) {
        dataStore.edit { prefs ->
            // Purchase/restore must not replenish the first-export allowance.
            prefs[Keys.IS_PURCHASED] = purchased
        }
    }

    override val hasCompletedOnboarding: Flow<Boolean> = dataStore.data.map { prefs ->
        prefs[Keys.HAS_COMPLETED_ONBOARDING] ?: false
    }

    override suspend fun resolveOnboardingCompletion(): Boolean {
        var resolved = false
        dataStore.edit { prefs ->
            val storedCompletion = prefs[Keys.HAS_COMPLETED_ONBOARDING]
            resolved = resolveOnboardingCompletionMigration(
                storedCompletion = storedCompletion,
                existingFolderUri = prefs[Keys.EXPORT_FOLDER_URI],
            )
            if (storedCompletion == null) {
                prefs[Keys.HAS_COMPLETED_ONBOARDING] = resolved
            }
        }
        return resolved
    }

    override suspend fun setOnboardingCompleted(completed: Boolean) {
        dataStore.edit { prefs ->
            prefs[Keys.HAS_COMPLETED_ONBOARDING] = completed
        }
    }

    override suspend fun getSuccessfulExportCount(): Int =
        dataStore.data.map { it[Keys.SUCCESSFUL_EXPORT_COUNT] ?: 0 }.first()

    override suspend fun recordReviewEligibleSuccess(epochDay: Long) {
        dataStore.edit { prefs -> prefs.recordReviewSuccess(epochDay) }
    }

    override suspend fun recordScheduledReviewSuccess(epochDay: Long) {
        dataStore.edit { prefs ->
            prefs.recordReviewSuccess(epochDay)
            prefs[Keys.SCHEDULED_REVIEW_MOMENT_PENDING] = true
        }
    }

    override suspend fun takeScheduledReviewMoment(): Boolean {
        var pending = false
        dataStore.edit { prefs ->
            pending = prefs[Keys.SCHEDULED_REVIEW_MOMENT_PENDING] ?: false
            prefs.remove(Keys.SCHEDULED_REVIEW_MOMENT_PENDING)
        }
        return pending
    }

    private fun MutablePreferences.recordReviewSuccess(epochDay: Long) {
        val previous = (this[Keys.SUCCESSFUL_EXPORT_COUNT] ?: 0).coerceAtLeast(0)
        this[Keys.SUCCESSFUL_EXPORT_COUNT] = if (previous == Int.MAX_VALUE) previous else previous + 1
        val lastDay = this[Keys.REVIEW_LAST_SUCCESS_EPOCH_DAY]
        if (lastDay == epochDay) return
        this[Keys.REVIEW_SUCCESS_DAY_COUNT] = nextReviewSuccessDayCount(
            currentDayCount = this[Keys.REVIEW_SUCCESS_DAY_COUNT],
            hasTrackedDay = lastDay != null,
            previousSuccessCount = previous,
        )
        this[Keys.REVIEW_LAST_SUCCESS_EPOCH_DAY] = epochDay
    }

    override suspend fun recordSuccessfulExportOnce(operationId: String): Boolean {
        require(runCatching { java.util.UUID.fromString(operationId).toString() == operationId }.getOrDefault(false)) {
            "Invalid successful-export operation identity."
        }
        var recorded = false
        dataStore.edit { prefs ->
            val operations = prefs[Keys.DIRECT_SUCCESSFUL_OPERATION_IDS].orEmpty()
            if (operationId !in operations) {
                prefs.recordReviewSuccess(LocalDate.now().toEpochDay())
                prefs[Keys.DIRECT_SUCCESSFUL_OPERATION_IDS] = operations + operationId
                recorded = true
            }
        }
        return recorded
    }

    override suspend fun getReviewPromptState(migrationEpochMillis: Long): ReviewPromptState {
        require(migrationEpochMillis >= 0)
        var state: ReviewPromptState? = null
        dataStore.edit { prefs ->
            val attempt = resolveReviewAttemptEpochMillis(
                currentAttemptEpochMillis = prefs[Keys.LAST_REVIEW_ATTEMPT_EPOCH_MILLIS],
                legacyRequested = prefs[Keys.LEGACY_HAS_REQUESTED_REVIEW] ?: false,
                migrationEpochMillis = migrationEpochMillis,
            )
            if (prefs[Keys.LAST_REVIEW_ATTEMPT_EPOCH_MILLIS] == null && attempt != null) {
                prefs[Keys.LAST_REVIEW_ATTEMPT_EPOCH_MILLIS] = attempt
            }
            prefs.remove(Keys.LEGACY_HAS_REQUESTED_REVIEW)
            state = ReviewPromptState(
                successfulExportCount = (prefs[Keys.SUCCESSFUL_EXPORT_COUNT] ?: 0).coerceAtLeast(0),
                successDayCount = (prefs[Keys.REVIEW_SUCCESS_DAY_COUNT] ?: 0).coerceAtLeast(0),
                lastAttemptEpochMillis = attempt,
                lastAttemptAppVersionCode = prefs[Keys.LAST_REVIEW_ATTEMPT_VERSION_CODE],
                lastFailedRequestEpochMillis = prefs[Keys.LAST_REVIEW_FAILURE_EPOCH_MILLIS]?.takeIf { it >= 0 },
                lastSuccessEpochDay = prefs[Keys.REVIEW_LAST_SUCCESS_EPOCH_DAY],
            )
        }
        return requireNotNull(state)
    }

    override suspend fun recordReviewAttempt(epochMillis: Long, appVersionCode: Long) {
        require(epochMillis >= 0)
        dataStore.edit { prefs ->
            prefs[Keys.LAST_REVIEW_ATTEMPT_EPOCH_MILLIS] = epochMillis
            prefs[Keys.LAST_REVIEW_ATTEMPT_VERSION_CODE] = appVersionCode
            prefs.remove(Keys.LAST_REVIEW_FAILURE_EPOCH_MILLIS)
            prefs.remove(Keys.LEGACY_HAS_REQUESTED_REVIEW)
        }
    }

    override suspend fun recordReviewRequestFailure(epochMillis: Long) {
        require(epochMillis >= 0)
        dataStore.edit { prefs -> prefs[Keys.LAST_REVIEW_FAILURE_EPOCH_MILLIS] = epochMillis }
    }

    override val selectedHealthProviderId: Flow<String> = dataStore.data.map { prefs ->
        prefs[Keys.SELECTED_HEALTH_PROVIDER_ID] ?: DEFAULT_HEALTH_PROVIDER_ID
    }

    override val connectedHealthProviderIds: Flow<Set<String>> = dataStore.data.map { prefs ->
        prefs[Keys.CONNECTED_HEALTH_PROVIDER_IDS] ?: setOf(DEFAULT_HEALTH_PROVIDER_ID)
    }

    override suspend fun getSelectedHealthProviderId(): String =
        selectedHealthProviderId.first()

    override suspend fun setSelectedHealthProviderId(providerId: String) {
        dataStore.edit { prefs ->
            prefs[Keys.SELECTED_HEALTH_PROVIDER_ID] = providerId
        }
    }

    override suspend fun getConnectedHealthProviderIds(): Set<String> =
        connectedHealthProviderIds.first()

    override suspend fun setHealthProviderConnected(providerId: String, connected: Boolean) {
        dataStore.edit { prefs ->
            val current = prefs[Keys.CONNECTED_HEALTH_PROVIDER_IDS] ?: setOf(DEFAULT_HEALTH_PROVIDER_ID)
            prefs[Keys.CONNECTED_HEALTH_PROVIDER_IDS] = if (connected) {
                current + providerId
            } else {
                (current - providerId).ifEmpty { setOf(DEFAULT_HEALTH_PROVIDER_ID) }
            }
        }
    }

    override val firstHealthPermissionGrantDate: Flow<LocalDate?> = dataStore.data.map { prefs ->
        prefs[Keys.FIRST_HEALTH_PERMISSION_GRANT_DATE]?.let { rawDate ->
            runCatching { LocalDate.parse(rawDate) }.getOrNull()
        }
    }

    override suspend fun getFirstHealthPermissionGrantDate(): LocalDate? =
        firstHealthPermissionGrantDate.first()

    override suspend fun recordHealthPermissionGrantDateIfAbsent(date: LocalDate) {
        dataStore.edit { prefs ->
            if (prefs[Keys.FIRST_HEALTH_PERMISSION_GRANT_DATE].isNullOrBlank()) {
                prefs[Keys.FIRST_HEALTH_PERMISSION_GRANT_DATE] = date.toString()
            }
        }
    }

    override val lastPresentedReleaseVersion: Flow<String?> = dataStore.data.map { prefs ->
        prefs[Keys.LAST_PRESENTED_RELEASE_VERSION]
    }

    override suspend fun getLastPresentedReleaseVersion(): String? =
        lastPresentedReleaseVersion.first()

    override suspend fun setLastPresentedReleaseVersion(version: String) {
        dataStore.edit { prefs ->
            prefs[Keys.LAST_PRESENTED_RELEASE_VERSION] = version
        }
    }

    companion object {
        /** Uses the admitted disconnect edit, preserving pending runtime metadata verbatim. */
        internal fun disableGoogleDriveSchedule(prefs: MutablePreferences) {
            val raw = prefs[Keys.EXPORT_SETTINGS] ?: return
            val settings = decodePersistedExportSettings(raw)
            if (!settings.scheduleEnabled || settings.scheduledExportTarget != ExportTarget.GOOGLE_DRIVE) return
            val root = Json.parseToJsonElement(raw).jsonObject
            prefs[Keys.EXPORT_SETTINGS] = JsonObject(root + ("scheduleEnabled" to JsonPrimitive(false))).toString()
        }

        const val FREE_EXPORT_LIMIT = FreemiumPolicy.FREE_EXPORT_LIMIT
        const val DEFAULT_HEALTH_PROVIDER_ID = "health_connect"
    }
}

internal fun resolveOnboardingCompletionMigration(
    storedCompletion: Boolean?,
    existingFolderUri: String?,
): Boolean = storedCompletion ?: !existingFolderUri.isNullOrEmpty()

internal fun resolveFreeExportsUsed(currentUsed: Int?, legacyRemaining: Int?): Int = when {
    currentUsed != null -> FreemiumPolicy.sanitizedUsedCount(currentUsed)
    legacyRemaining != null -> FreemiumPolicy.usedCountFromLegacyRemaining(legacyRemaining)
    else -> 0
}

/**
 * Distinct success days after a new day's success. Counts recorded before days were
 * tracked represent one earlier day, so upgraded users are not reset to zero.
 */
internal fun nextReviewSuccessDayCount(
    currentDayCount: Int?,
    hasTrackedDay: Boolean,
    previousSuccessCount: Int,
): Int {
    var days = (currentDayCount ?: 0).coerceAtLeast(0)
    if (!hasTrackedDay && previousSuccessCount > 0) days = maxOf(days, 1)
    return if (days == Int.MAX_VALUE) days else days + 1
}

internal fun resolveReviewAttemptEpochMillis(
    currentAttemptEpochMillis: Long?,
    legacyRequested: Boolean,
    migrationEpochMillis: Long,
): Long? {
    require(migrationEpochMillis >= 0)
    return currentAttemptEpochMillis?.takeIf { it >= 0 }
        ?: migrationEpochMillis.takeIf { legacyRequested }
}

internal fun decodePersistedExportSettings(rawJson: String): ExportSettings {
    val json = Json { ignoreUnknownKeys = true }
    val root = json.parseToJsonElement(rawJson).jsonObject
    val sanitizedRoot = root.withFailClosedPendingMetadata()
    val decoded = json.decodeFromString<ExportSettings>(sanitizedRoot.toString())
    val hasMultiFormatKey = root.containsKey("exportFormats")
    var migrated = if (hasMultiFormatKey) decoded else decoded.copy(exportFormats = setOf(decoded.exportFormat))

    // Before the split, this one switch controlled both aliases and otherwise-lost native values.
    // Freeze that exact behavior explicitly so old scripts/plugins cannot change on upgrade.
    val formatObject = root["formatCustomization"]?.let { element ->
        runCatching { element.jsonObject }.getOrNull()
    }
    val hasSplitSwitches = formatObject?.containsKey("includeLegacyAndroidAliases") == true ||
        formatObject?.containsKey("includeAndroidNativeFields") == true
    if (!hasSplitSwitches) {
        @Suppress("DEPRECATION")
        val legacy = migrated.formatCustomization.includeAndroidCompatibilityKeys
        migrated = migrated.copy(
            formatCustomization = migrated.formatCustomization.copy(
                includeLegacyAndroidAliases = legacy,
                includeAndroidNativeFields = legacy,
                compatibilitySchemaProfile = CompatibilitySchemaProfile.IOS_V4_FROZEN,
            )
        )
    }
    // iPhone file naming is for new installs only. Settings saved with individual tracking keep
    // Android's names (the flag is absent); a save that never configured it has no entries to rename.
    // New installs always save the key, so a save without it is an existing install, whose automations
    // may already have files under the original category folders: iPhone category names stay off.
    if (!root.containsKey("individualTracking")) {
        migrated = migrated.copy(individualTracking = IndividualTrackingSettings.iphoneDefaults().copy(iphoneCategoryNames = false))
    }
    return migrated.normalized()
}

/** Invalid pins may still migrate pre-capture; present invalid snapshots must remain fail-closed. */
private fun JsonObject.withFailClosedPendingMetadata(): JsonObject {
    val requests = this["pendingScheduledExportRequests"] as? JsonArray ?: return this
    val sanitized = requests.map { element ->
        val request = element as? JsonObject ?: return@map element
        var fields = request.toMap()

        val encodedPin = request["enginePin"]
        if (encodedPin != null && encodedPin !is JsonNull) {
            val pin = ExportEnginePinCodec.decodeOrNull(encodedPin.toString())
            if (pin == null || pin.engine == ExportEngineMode.legacy) {
                fields = fields + ("enginePin" to JsonNull)
            }
        }

        if (request.containsKey("settingsSnapshotJson")) {
            val encodedSnapshot = request["settingsSnapshotJson"]
            if (encodedSnapshot !is JsonPrimitive || !encodedSnapshot.isString) {
                // Keep a non-null, non-sensitive marker so recovery rejects the request instead of
                // silently interpreting corrupt durable metadata as an old missing snapshot.
                fields = fields + (
                    "settingsSnapshotJson" to JsonPrimitive(INVALID_SETTINGS_SNAPSHOT_MARKER)
                )
            }
        }
        JsonObject(fields)
    }
    return JsonObject(this + ("pendingScheduledExportRequests" to JsonArray(sanitized)))
}

private const val INVALID_SETTINGS_SNAPSHOT_MARKER = "invalid-durable-settings-snapshot"
