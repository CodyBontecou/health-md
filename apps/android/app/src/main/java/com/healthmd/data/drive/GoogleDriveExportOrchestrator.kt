package com.healthmd.data.drive

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import com.healthmd.data.settings.ConfigurationProtectionPersistence
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.model.HealthData
import com.healthmd.domain.repository.forCaptureOperation
import com.healthmd.domain.repository.RestorableHealthRepository
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.repository.HealthRepository
import java.time.LocalDate
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

/** Separate local selection keeps Google authority out of settings snapshots and Shared Setup. */
@Singleton
class GoogleDriveSelectionStore @Inject constructor(
    private val dataStore: DataStore<Preferences>,
) {
    private val key = stringPreferencesKey("active_google_drive_destination_id")
    val destinationId = dataStore.data.map { it[key] }
    suspend fun get(): String? = destinationId.first()
    suspend fun select(id: String?) {
        dataStore.edit { prefs -> if (id == null) prefs.remove(key) else prefs[key] = id }
    }

    /** A delayed OAuth result never changes active selection after protection is enabled. */
    suspend fun selectIfAllowed(id: String?): Boolean {
        var selected = false
        dataStore.edit { prefs ->
            if (prefs[ConfigurationProtectionPersistence.enabledKey] == true) return@edit
            if (id == null) prefs.remove(key) else prefs[key] = id
            selected = true
        }
        return selected
    }

    internal fun clearForDisconnect(prefs: MutablePreferences, destinationId: String) {
        if (prefs[key] == destinationId) prefs.remove(key)
    }
}

@Singleton
class GoogleDriveExportOrchestrator @Inject constructor(
    private val healthRepository: HealthRepository,
    private val bundleFactory: GeneratedExportBundleFactory,
    private val runner: GoogleDriveDestinationRunner,
) {
    suspend fun exportDates(
        dates: List<LocalDate>,
        settings: ExportSettings,
        destinationId: String,
        profileId: String? = null,
        source: String = "manual",
        operationId: String = UUID.randomUUID().toString(),
        settingsSnapshotJson: String? = null,
        onProgress: ((Int, Int, String) -> Unit)? = null,
    ): ExportResult {
        val normalized = dates.distinct().sorted()
        if (normalized.isEmpty()) return ExportResult(0, 0, target = ExportTarget.GOOGLE_DRIVE)
        var frozenSettingsSnapshotJson = settingsSnapshotJson ?: kotlinx.serialization.json.Json.encodeToString(
            ExportSettings.serializer(),
            settings,
        )
        when (val loaded = runner.recoveryJournal(operationId)) {
            GoogleDriveJournalLoad.Corrupt -> return failed(normalized, GoogleDriveErrorId.AMBIGUOUS_COMMIT, operationId)
            GoogleDriveJournalLoad.Missing -> {
                if (ManualDriveRetainedSnapshot.claims(settingsSnapshotJson)) {
                    return failed(normalized, GoogleDriveErrorId.REMOTE_CONFLICT, operationId)
                }
            }
            is GoogleDriveJournalLoad.Found -> {
                val journal = loaded.journal
                val retainedSnapshotJson = journal.settingsSnapshotJson
                if (settingsSnapshotJson != retainedSnapshotJson && ManualDriveRetainedSnapshot.claims(settingsSnapshotJson)) {
                    return failed(normalized, GoogleDriveErrorId.REMOTE_CONFLICT, operationId)
                }
                if (ManualDriveRetainedSnapshot.claims(retainedSnapshotJson)) {
                    val retained = ManualDriveRetainedSnapshot.read(journal)
                    if (retained == null || source != "manual" || profileId != null ||
                        destinationId != journal.destinationId ||
                        (settingsSnapshotJson != null && settingsSnapshotJson != retainedSnapshotJson) ||
                        !retained.matchesRequest(settings)
                    ) return failed(normalized, GoogleDriveErrorId.REMOTE_CONFLICT, operationId)
                    return resumeKnownManualUpload(normalized, operationId, journal)
                }
                if (settingsSnapshotJson == null) {
                    val stored = journal.settingsSnapshotJson?.let { AndroidExportSettingsSnapshotCodec.decodeOrNull(it) }
                    if (stored != null) frozenSettingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                        AndroidExportSettingsSnapshot.capture(
                            settings.copy(executionProviderCaptureAuthority = stored.providerCaptureAuthority),
                            stored.enginePin, java.time.ZoneId.of(stored.ianaTimeZone), stored.sleepCaptureContext))
                }
                val evidence = journal.captureEvidence
                if (evidence?.isValid() != true || journal.ownerDates != evidence.capturedOwnerDates ||
                    journal.destinationId != destinationId ||
                    journal.settingsSnapshotSha256 != sha256Hex(frozenSettingsSnapshotJson.encodeToByteArray()) ||
                    normalized.any { it.toString() !in evidence.requestedOwnerDates }
                ) return failed(normalized, GoogleDriveErrorId.REMOTE_CONFLICT, operationId)
                val resumed = runner.resumeIfPresent(
                    operationId = operationId,
                    expectedDestinationId = destinationId,
                    expectedOwnerDates = journal.ownerDates.map(LocalDate::parse),
                    expectedSettingsSnapshotSha256 = journal.settingsSnapshotSha256,
                ) ?: return failed(normalized, GoogleDriveErrorId.AMBIGUOUS_COMMIT, operationId)
                // A retry narrowed entirely to known capture failures is a new capture operation,
                // never an alias for the prior upload. Its deterministic ID survives another crash.
                if (resumed is GoogleDriveRunResult.Complete &&
                    normalized.all { date -> evidence.failedDates.any { it.date == date } }
                ) {
                    return exportDates(
                        normalized, settings, destinationId, profileId, source,
                        residualOperationId(operationId, normalized), frozenSettingsSnapshotJson, onProgress,
                    )
                }
                return resumed.toExportResult(normalized, operationId, evidence)
            }
        }
        val captured = mutableListOf<HealthData>()
        val failures = mutableListOf<FailedDateDetail>()
        val selection = settings.effectiveDataTypeSelection()
        var operationSettings = settings
        var operationSource: HealthRepository? = null
        var captureContext: AndroidCaptureContext? = null
        normalized.forEachIndexed { index, date ->
            onProgress?.invoke(index + 1, normalized.size, date.toString())
            if (healthRepository.isBeforeFirstUnlock()) {
                failures += FailedDateDetail(date, ExportFailureReason.DEVICE_LOCKED)
                return@forEachIndexed
            }
            val data = try {
                // Retained uploads can replay without Health Connect access, but every new
                // owner-date capture (including a residual retry) needs current permission.
                if (!healthRepository.hasPermissions()) {
                    failures += FailedDateDetail(date, ExportFailureReason.ACCESS_DENIED)
                    return@forEachIndexed
                }
                if (operationSource == null) {
                    val context = if (settings.executionSleepCaptureAuthorityIsFrozen || settings.executionSleepCaptureContext != null) {
                        AndroidCaptureContext.recovered(settings.executionSleepCaptureContext)
                    } else healthRepository.resolveCaptureContext().also { it.requireShippedProfile() }
                    operationSettings = settings.copy(executionSleepCaptureContext = context, executionSleepCaptureAuthorityIsFrozen = true)
                    if (!settings.executionProviderCaptureAuthorityIsFrozen && settings.executionProviderCaptureAuthority == null) {
                        val authority = (healthRepository as? RestorableHealthRepository)?.captureProviderAuthority()
                        if (authority != null) operationSettings = operationSettings.copy(
                            executionProviderCaptureAuthority = authority, executionProviderCaptureAuthorityIsFrozen = true)
                    }
                    captureContext = context
                    operationSource = healthRepository.forCaptureOperation(operationSettings)
                    if (settingsSnapshotJson == null) frozenSettingsSnapshotJson = AndroidExportSettingsSnapshotCodec.encodeCanonical(
                        AndroidExportSettingsSnapshot.capture(operationSettings, settings.executionEnginePin, context.zoneId))
                }
                val context = requireNotNull(captureContext)
                requireNotNull(operationSource).fetchHealthDataRange(
                    dates = listOf(date), dataTypes = selection,
                    includeGranularData = settings.shouldFetchGranularData(),
                    zoneId = context.zoneId, sleepDayAttributionOverride = context.explicitSleepDayAttributionOverride,
                    detail = settings.captureDetailSelection(),
                ).firstOrNull()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: SecurityException) {
                failures += FailedDateDetail(date, ExportFailureReason.ACCESS_DENIED)
                return@forEachIndexed
            } catch (_: Exception) {
                failures += FailedDateDetail(date, ExportFailureReason.HEALTH_CONNECT_ERROR)
                return@forEachIndexed
            }?.filtered(selection)?.filtered(settings.metricSelection, requireNotNull(captureContext))
            if (data == null) {
                failures += FailedDateDetail(date, ExportFailureReason.NO_HEALTH_DATA)
                return@forEachIndexed
            }
            if (!data.hasAnyData) {
                failures += FailedDateDetail(date, ExportFailureReason.NO_HEALTH_DATA)
            } else {
                captured += data
            }
        }
        if (captured.isEmpty()) {
            return ExportResult(0, normalized.size, failures, target = ExportTarget.GOOGLE_DRIVE,
                freshCaptureRetryDates = normalized.toSet())
        }
        val bundle = try {
            bundleFactory.daily(
                operationId = operationId,
                profileId = profileId,
                source = source,
                data = captured,
                settings = operationSettings.copy(exportTarget = ExportTarget.GOOGLE_DRIVE),
                settingsSnapshotJson = frozenSettingsSnapshotJson,
                requestedDates = normalized,
                captureFailures = failures,
            )
        } catch (_: Exception) {
            return ExportResult(
                0,
                normalized.size,
                normalized.map { FailedDateDetail(it, ExportFailureReason.FILE_WRITE_ERROR) },
                target = ExportTarget.GOOGLE_DRIVE,
            )
        }
        return runner.run(bundle, destinationId).toExportResult(normalized, operationId, bundle.captureEvidence)
    }

    suspend fun acknowledgeAfterHistory(operationId: String): Boolean =
        runner.acknowledgeAfterHistory(operationId)

    /** History has only a logical handle; residual capture uses the journal's frozen authority. */
    suspend fun retryFromHistory(dates: List<LocalDate>, operationId: String, currentSettings: ExportSettings): ExportResult {
        val journal = (runner.recoveryJournal(operationId) as? GoogleDriveJournalLoad.Found)?.journal
            ?: return failed(dates, GoogleDriveErrorId.AMBIGUOUS_COMMIT, operationId)
        val snapshotJson = journal.settingsSnapshotJson
            ?: return failed(dates, GoogleDriveErrorId.REMOTE_CONFLICT, operationId)
        if (ManualDriveRetainedSnapshot.claims(snapshotJson)) {
            if (ManualDriveRetainedSnapshot.read(journal) == null) {
                return failed(dates, GoogleDriveErrorId.REMOTE_CONFLICT, operationId)
            }
            return resumeKnownManualUpload(dates.distinct().sorted(), operationId, journal)
        }
        val restored = runCatching {
            val snapshot = runCatching { AndroidExportSettingsSnapshotCodec.decode(snapshotJson) }.getOrNull()
            if (snapshot != null) snapshot.restoreOnto(currentSettings).copy(
                executionEnginePin = snapshot.enginePin, executionEngineAuthorityIsFrozen = true,
            ) else kotlinx.serialization.json.Json.decodeFromString(ExportSettings.serializer(), snapshotJson)
        }.getOrNull() ?: return failed(dates, GoogleDriveErrorId.REMOTE_CONFLICT, operationId)
        return exportDates(dates, restored, journal.destinationId, journal.profileId, "retry", operationId, snapshotJson)
    }

    private suspend fun resumeKnownManualUpload(
        dates: List<LocalDate>,
        operationId: String,
        journal: GoogleDriveOperationJournal,
    ): ExportResult {
        if (dates.isEmpty()) return ExportResult(0, 0, target = ExportTarget.GOOGLE_DRIVE)
        val evidence = journal.captureEvidence
        // The read-first owner serves only already captured dates. Unknown or residual input
        // cannot finish an upload or create a child that inherits an unqualified snapshot.
        if (operationId != journal.operationId || evidence?.isValid() != true ||
            journal.ownerDates.size != 1 || journal.ownerDates != evidence.capturedOwnerDates ||
            dates.any { it.toString() !in evidence.capturedOwnerDates }
        ) return failed(dates, GoogleDriveErrorId.REMOTE_CONFLICT, operationId)
        val resumed = runner.resumeIfPresent(
            operationId = operationId,
            expectedDestinationId = journal.destinationId,
            expectedOwnerDates = journal.ownerDates.map(LocalDate::parse),
            expectedSettingsSnapshotSha256 = journal.settingsSnapshotSha256,
        ) ?: return failed(dates, GoogleDriveErrorId.AMBIGUOUS_COMMIT, operationId)
        return resumed.toExportResult(dates, operationId, evidence)
    }

    private fun GoogleDriveRunResult.toExportResult(
        dates: List<LocalDate>,
        operationId: String,
        evidence: GoogleDriveCaptureEvidence,
    ): ExportResult {
        val captured = dates.filter { it.toString() in evidence.capturedOwnerDates }
        val captureFailures = evidence.failedDates.filter { it.date in dates }
        return ExportResult(
            // An artifact prefix cannot prove completion of any owner date.
            successCount = if (this is GoogleDriveRunResult.Complete) captured.size else 0,
            totalCount = dates.size,
            failedDateDetails = captureFailures + if (this is GoogleDriveRunResult.Stopped) captured.map {
                FailedDateDetail(it, error.toFailureReason(), error.serialId)
            } else emptyList(),
            target = ExportTarget.GOOGLE_DRIVE,
            artifactCount = when (this) {
                is GoogleDriveRunResult.Complete -> artifactCount
                is GoogleDriveRunResult.Stopped -> completedArtifactCount
            },
            retryDriveOperationIds = captured.associateWith { operationId },
            freshCaptureRetryDates = captureFailures.mapTo(linkedSetOf()) { it.date },
        )
    }

    private fun failed(dates: List<LocalDate>, error: GoogleDriveErrorId, operationId: String) = ExportResult(
        0, dates.size, dates.map { FailedDateDetail(it, error.toFailureReason(), error.serialId) },
        target = ExportTarget.GOOGLE_DRIVE, retryDriveOperationIds = dates.associateWith { operationId },
    )

    private fun residualOperationId(operationId: String, dates: List<LocalDate>): String =
        "drive-residual-" + sha256Hex(("healthmd.drive.residual.v1\u0000$operationId\u0000" +
            dates.joinToString("\u0000")).encodeToByteArray())
}

internal val GoogleDriveErrorId.serialId: String
    get() = name.lowercase()

internal fun GoogleDriveErrorId.toFailureReason(): ExportFailureReason = when (this) {
    GoogleDriveErrorId.CONFIGURATION_MISSING -> ExportFailureReason.UNKNOWN
    GoogleDriveErrorId.REAUTHORIZATION_REQUIRED,
    GoogleDriveErrorId.ACCOUNT_MISMATCH,
    GoogleDriveErrorId.PERMISSION_DENIED -> ExportFailureReason.ACCESS_DENIED
    GoogleDriveErrorId.FOLDER_UNAVAILABLE,
    GoogleDriveErrorId.REMOTE_CONFLICT,
    GoogleDriveErrorId.AMBIGUOUS_COMMIT,
    GoogleDriveErrorId.CHECKSUM_MISMATCH,
    GoogleDriveErrorId.PARTIAL_COMPLETION -> ExportFailureReason.FILE_WRITE_ERROR
    GoogleDriveErrorId.QUOTA_EXCEEDED,
    GoogleDriveErrorId.RATE_LIMITED -> ExportFailureReason.RATE_LIMITED
}
