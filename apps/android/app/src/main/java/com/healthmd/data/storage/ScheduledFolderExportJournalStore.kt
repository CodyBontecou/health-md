package com.healthmd.data.storage

import android.content.Context
import com.healthmd.domain.exportengine.AndroidExportProfile
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.ExportEnginePinCodec
import com.healthmd.domain.model.ExportFailureReason
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.text.Normalizer
import java.util.Base64
import java.util.Locale
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
internal enum class ScheduledFolderJournalPhase { CAPTURING, READY }

@Serializable
internal enum class ScheduledFolderArtifactState {
    PREPARED,
    BINDING,
    STAGING_BOUND,
    STAGING_WRITTEN,
    BOUND,
    ACKNOWLEDGED,
}

@Serializable
internal data class ScheduledFolderJournalArtifact(
    val artifactId: String,
    val relativePath: String,
    val stagingRelativePath: String,
    val mediaType: String,
    val writeMode: String = "overwrite",
    val byteCount: Int,
    val sha256: String,
    val contentBase64: String,
    val state: ScheduledFolderArtifactState = ScheduledFolderArtifactState.PREPARED,
    val documentId: String? = null,
)

@Serializable
internal data class ScheduledFolderJournalDay(
    val ownerDate: String,
    val artifacts: List<ScheduledFolderJournalArtifact>,
)

@Serializable
internal data class ScheduledFolderJournalFailure(
    val ownerDate: String,
    val reason: String,
)

@Serializable
internal data class ScheduledFolderExportJournal(
    val schema: String = SCHEMA,
    val version: Int = VERSION,
    val operationId: String,
    val folderUri: String,
    val settingsSnapshotSha256: String,
    val enginePinJson: String,
    val ownerDates: List<String>,
    val phase: ScheduledFolderJournalPhase,
    val planSha256: String? = null,
    val days: List<ScheduledFolderJournalDay> = emptyList(),
    val captureFailures: List<ScheduledFolderJournalFailure> = emptyList(),
) {
    companion object {
        const val SCHEMA = "healthmd.android.scheduled_folder_export"
        const val VERSION = 1
    }
}

internal sealed interface ScheduledFolderJournalLoad {
    data object Missing : ScheduledFolderJournalLoad
    data object Corrupt : ScheduledFolderJournalLoad
    data class Found(val journal: ScheduledFolderExportJournal) : ScheduledFolderJournalLoad
}

internal enum class ScheduledFolderJournalSave {
    CREATED, UPDATED, FAILED,
}

@Singleton
class ScheduledFolderExportJournalStore private constructor(
    private val directory: File,
    private val directorySync: (File) -> Boolean,
) {
    @Inject
    constructor(@ApplicationContext context: Context) : this(
        File(context.noBackupFilesDir, DIRECTORY_NAME),
        ::syncDirectoryOnAndroid,
    )

    internal constructor(
        directory: File,
        @Suppress("UNUSED_PARAMETER") testOnly: Unit = Unit,
        directorySync: (File) -> Boolean = { true },
    ) : this(directory, directorySync)

    // Historical binaries only know DIRECTORY_NAME. Successor journals keep the
    // same immutable grammar but are never exposed in that directory on creation.
    private val successorDirectory = File(directory.parentFile, "${directory.name}.sleep-attribution-v1")
    private val journalDirectories get() = listOf(directory, successorDirectory)

    private val json = Json {
        encodeDefaults = true
        explicitNulls = true
        ignoreUnknownKeys = false
        isLenient = false
    }

    internal suspend fun load(operationId: String): ScheduledFolderJournalLoad =
        withContext(Dispatchers.IO) {
            withJournalLock {
                if (!validOperationId(operationId)) return@withJournalLock ScheduledFolderJournalLoad.Corrupt
                journalDirectories.forEach(::purgeTemporaryFiles)
                loadLocked(operationId)
            }
        }

    internal suspend fun save(journal: ScheduledFolderExportJournal): Boolean =
        saveWithDisposition(journal) != ScheduledFolderJournalSave.FAILED

    internal suspend fun saveWithDisposition(journal: ScheduledFolderExportJournal): ScheduledFolderJournalSave =
        withContext(Dispatchers.IO) {
            try {
                withJournalLock {
                    if (!isStructurallyValid(journal)) return@withJournalLock ScheduledFolderJournalSave.FAILED
                    val existing = loadLocked(journal.operationId)
                    if (existing == ScheduledFolderJournalLoad.Corrupt) return@withJournalLock ScheduledFolderJournalSave.FAILED
                    if (existing is ScheduledFolderJournalLoad.Found &&
                        !preservesAuthority(existing.journal, journal)
                    ) return@withJournalLock ScheduledFolderJournalSave.FAILED
                    val targetDirectory = if (existing is ScheduledFolderJournalLoad.Found) {
                        // Preserve a draft journal's original location; do not migrate its bytes.
                        journalDirectories.single { fileFor(journal.operationId, it).exists() }
                    } else {
                        val pin = ExportEnginePinCodec.decodeOrNull(journal.enginePinJson) ?: return@withJournalLock ScheduledFolderJournalSave.FAILED
                        if (pin.profile == AndroidExportProfile.android_sleep_v6) successorDirectory else directory
                    }
                    if (!targetDirectory.exists() && !targetDirectory.mkdirs()) return@withJournalLock ScheduledFolderJournalSave.FAILED
                    // The new directory name must be durable before its first accepted job.
                    // Repeat on retry even if mkdir succeeded before a previous sync failed.
                    val parent = targetDirectory.parentFile ?: return@withJournalLock ScheduledFolderJournalSave.FAILED
                    if (!directorySync(parent)) return@withJournalLock ScheduledFolderJournalSave.FAILED
                    purgeTemporaryFiles(targetDirectory)
                    val target = fileFor(journal.operationId, targetDirectory)
                    val temporary = File(targetDirectory, ".${target.name}.${System.nanoTime()}.tmp")
                    try {
                        val encodedBytes = json.encodeToString(journal)
                            .toByteArray(StandardCharsets.UTF_8)
                        check(encodedBytes.size <= MAX_JOURNAL_FILE_BYTES)
                        FileOutputStream(temporary).use { output ->
                            output.write(encodedBytes)
                            output.flush()
                            output.fd.sync()
                        }
                        try {
                            Files.move(
                                temporary.toPath(),
                                target.toPath(),
                                StandardCopyOption.ATOMIC_MOVE,
                                StandardCopyOption.REPLACE_EXISTING,
                            )
                        } catch (_: java.nio.file.AtomicMoveNotSupportedException) {
                            Files.move(
                                temporary.toPath(),
                                target.toPath(),
                                StandardCopyOption.REPLACE_EXISTING,
                            )
                        }
                        check(directorySync(targetDirectory))
                        if (existing == ScheduledFolderJournalLoad.Missing) ScheduledFolderJournalSave.CREATED
                        else ScheduledFolderJournalSave.UPDATED
                    } catch (_: Exception) {
                        ScheduledFolderJournalSave.FAILED
                    } finally {
                        if (temporary.exists()) temporary.delete()
                    }
                }
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                ScheduledFolderJournalSave.FAILED
            }
        }

    internal suspend fun discard(operationId: String) = withContext(Dispatchers.IO) {
        withJournalLock {
            if (validOperationId(operationId)) {
                journalDirectories.forEach { location -> runCatching { fileFor(operationId, location).delete() } }
            }
        }
    }

    /// One transaction spans both historical and successor namespaces. The
    /// process mutex avoids overlapping JVM file locks; the persistent file
    /// lock serializes cooperating app processes. Never unlink the lock inode.
    private suspend fun <T> withJournalLock(block: () -> T): T = transactionMutex.withLock {
        val parent = directory.absoluteFile.parentFile ?: error("Missing journal parent")
        check(parent.isDirectory || parent.mkdirs())
        RandomAccessFile(File(parent, ".${directory.name}.journal.lock"), "rw").use { file ->
            file.channel.lock().use { block() }
        }
    }

    private fun loadLocked(operationId: String): ScheduledFolderJournalLoad {
        val files = journalDirectories.map { fileFor(operationId, it) }.filter { it.exists() }
        if (files.isEmpty()) return ScheduledFolderJournalLoad.Missing
        if (files.size != 1) return ScheduledFolderJournalLoad.Corrupt
        val file = files.single()
        if (!file.isFile || file.length() !in 1..MAX_JOURNAL_FILE_BYTES) return ScheduledFolderJournalLoad.Corrupt
        val journal = runCatching {
            json.decodeFromString<ScheduledFolderExportJournal>(file.readText())
        }.getOrNull() ?: return ScheduledFolderJournalLoad.Corrupt
        if (!isStructurallyValid(journal) || journal.operationId != operationId ||
            (file.parentFile == successorDirectory &&
                ExportEnginePinCodec.decodeOrNull(journal.enginePinJson)?.profile != AndroidExportProfile.android_sleep_v6)
        ) return ScheduledFolderJournalLoad.Corrupt
        return ScheduledFolderJournalLoad.Found(journal)
    }

    private fun preservesAuthority(
        existing: ScheduledFolderExportJournal,
        next: ScheduledFolderExportJournal,
    ): Boolean = existing.enginePinJson == next.enginePinJson &&
        existing.settingsSnapshotSha256 == next.settingsSnapshotSha256 &&
        existing.folderUri == next.folderUri && existing.ownerDates == next.ownerDates &&
        (existing.phase != ScheduledFolderJournalPhase.READY ||
            (next.phase == ScheduledFolderJournalPhase.READY && existing.planSha256 == next.planSha256 &&
                preservesArtifactFrontier(existing, next)))

    private fun preservesArtifactFrontier(
        existing: ScheduledFolderExportJournal,
        next: ScheduledFolderExportJournal,
    ): Boolean {
        val previousArtifacts = existing.days.flatMap { it.artifacts }
        val nextArtifacts = next.days.flatMap { it.artifacts }
        return previousArtifacts.size == nextArtifacts.size &&
            previousArtifacts.zip(nextArtifacts).all { (previous, following) ->
                previous.artifactId == following.artifactId && preservesArtifactCheckpoint(previous, following)
            }
    }

    private fun preservesArtifactCheckpoint(
        previous: ScheduledFolderJournalArtifact,
        next: ScheduledFolderJournalArtifact,
    ): Boolean {
        if (previous.state == next.state) return previous.documentId == next.documentId
        return when (previous.state) {
            ScheduledFolderArtifactState.PREPARED -> next.state == ScheduledFolderArtifactState.BINDING
            ScheduledFolderArtifactState.BINDING -> if (previous.documentId == null) {
                next.state == ScheduledFolderArtifactState.STAGING_BOUND
            } else {
                next.state == ScheduledFolderArtifactState.BOUND && previous.documentId == next.documentId
            }
            ScheduledFolderArtifactState.STAGING_BOUND ->
                next.state == ScheduledFolderArtifactState.STAGING_WRITTEN && previous.documentId == next.documentId
            // SAF promotion can return a new document identity. The writer verifies
            // the exact staged bytes and rename result before persisting this step.
            ScheduledFolderArtifactState.STAGING_WRITTEN -> next.state == ScheduledFolderArtifactState.BOUND
            ScheduledFolderArtifactState.BOUND ->
                next.state == ScheduledFolderArtifactState.ACKNOWLEDGED && previous.documentId == next.documentId
            ScheduledFolderArtifactState.ACKNOWLEDGED -> false
        }
    }

    internal fun isStructurallyValid(journal: ScheduledFolderExportJournal): Boolean {
        if (journal.schema != ScheduledFolderExportJournal.SCHEMA ||
            journal.version != ScheduledFolderExportJournal.VERSION ||
            !validOperationId(journal.operationId) ||
            journal.folderUri.isBlank() || journal.folderUri.length > MAX_FOLDER_URI_LENGTH ||
            !journal.settingsSnapshotSha256.isSha256()
        ) return false

        val pin = ExportEnginePinCodec.decodeOrNull(journal.enginePinJson) ?: return false
        if (pin.engine == ExportEngineMode.legacy || !ExportEnginePinCodec.isStructurallyValid(pin)) {
            return false
        }

        if (journal.ownerDates.isEmpty() || journal.ownerDates.size > MAX_OWNER_DATES ||
            journal.ownerDates != journal.ownerDates.distinct().sorted() ||
            journal.ownerDates.any { !isCanonicalDate(it) }
        ) return false

        if (journal.phase == ScheduledFolderJournalPhase.CAPTURING) {
            return journal.planSha256 == null &&
                journal.days.isEmpty() && journal.captureFailures.isEmpty()
        }
        if (journal.planSha256?.isSha256() != true ||
            scheduledFolderImmutablePlanSha256(journal) != journal.planSha256
        ) return false

        val dayDates = journal.days.map { it.ownerDate }
        val failureDates = journal.captureFailures.map { it.ownerDate }
        if (dayDates != dayDates.distinct().sorted() ||
            failureDates != failureDates.distinct().sorted() ||
            dayDates.any { it !in journal.ownerDates } ||
            failureDates.any { it !in journal.ownerDates } ||
            dayDates.toSet().intersect(failureDates.toSet()).isNotEmpty() ||
            (dayDates + failureDates).toSet() != journal.ownerDates.toSet()
        ) return false

        if (journal.captureFailures.any { failure ->
                runCatching { ExportFailureReason.valueOf(failure.reason) }.isFailure
            }
        ) return false

        val artifacts = journal.days.flatMap { day ->
            if (!isCanonicalDate(day.ownerDate) || day.artifacts.isEmpty() ||
                day.artifacts.size > MAX_ARTIFACTS_PER_DAY
            ) return false
            day.artifacts
        }
        if (artifacts.size > MAX_ARTIFACTS) return false
        if (artifacts.map { it.artifactId }.distinct().size != artifacts.size) return false
        val allPathKeys = artifacts.flatMap { artifact ->
            listOf(
                collisionKey(artifact.relativePath),
                collisionKey(artifact.stagingRelativePath),
            )
        }
        if (allPathKeys.distinct().size != allPathKeys.size) return false

        var totalBytes = 0L
        for (artifact in artifacts) {
            if (!artifact.artifactId.matches(OPAQUE_ID) ||
                !validRelativePath(artifact.relativePath) ||
                !validRelativePath(artifact.stagingRelativePath) ||
                artifact.relativePath == artifact.stagingRelativePath ||
                !artifact.mediaType.matches(MEDIA_TYPE) ||
                artifact.writeMode != "overwrite" ||
                artifact.byteCount !in 0..MAX_ARTIFACT_BYTES ||
                !artifact.sha256.isSha256() ||
                artifact.documentId?.let { it.isBlank() || it.length > MAX_DOCUMENT_ID_LENGTH || it.hasControl() } == true ||
                (artifact.state == ScheduledFolderArtifactState.PREPARED && artifact.documentId != null) ||
                (artifact.state in setOf(
                    ScheduledFolderArtifactState.STAGING_BOUND,
                    ScheduledFolderArtifactState.STAGING_WRITTEN,
                    ScheduledFolderArtifactState.BOUND,
                    ScheduledFolderArtifactState.ACKNOWLEDGED,
                ) && artifact.documentId == null)
            ) return false
            val bytes = runCatching { Base64.getDecoder().decode(artifact.contentBase64) }.getOrNull()
                ?: return false
            if (bytes.size != artifact.byteCount ||
                Base64.getEncoder().encodeToString(bytes) != artifact.contentBase64 ||
                sha256Hex(bytes) != artifact.sha256
            ) return false
            totalBytes += bytes.size
            if (totalBytes > MAX_TOTAL_ARTIFACT_BYTES) return false
        }
        return true
    }

    private fun purgeTemporaryFiles(location: File) {
        location.listFiles { file -> file.name.startsWith('.') && file.name.endsWith(".tmp") }
            ?.take(MAX_TEMP_FILES_TO_PURGE)
            ?.forEach { file -> runCatching { file.delete() } }
    }

    private fun fileFor(operationId: String, location: File): File =
        File(location, "${sha256Hex(operationId.toByteArray(StandardCharsets.UTF_8))}.json")

    private fun validOperationId(value: String): Boolean = value.matches(OPERATION_ID)

    private fun isCanonicalDate(value: String): Boolean =
        value.matches(DATE) && runCatching { java.time.LocalDate.parse(value).toString() == value }.getOrDefault(false)

    private fun validRelativePath(value: String): Boolean {
        if (value.isBlank() || value.length > MAX_PATH_LENGTH || value.startsWith('/') || '\\' in value || value.hasControl()) {
            return false
        }
        return value.split('/').all { it.isNotBlank() && it != "." && it != ".." }
    }

    private fun collisionKey(value: String): String =
        Normalizer.normalize(value, Normalizer.Form.NFC).lowercase(Locale.ROOT)

    private fun String.isSha256(): Boolean = matches(SHA256)
    private fun String.hasControl(): Boolean = any(Char::isISOControl)

    companion object {
        private val transactionMutex = Mutex()
        private const val DIRECTORY_NAME = "scheduled-folder-export-v1"
        private const val MAX_JOURNAL_FILE_BYTES = 48_000_000
        private const val MAX_TEMP_FILES_TO_PURGE = 64
        private const val MAX_FOLDER_URI_LENGTH = 8_192
        private const val MAX_DOCUMENT_ID_LENGTH = 8_192
        private const val MAX_PATH_LENGTH = 1_024
        private const val MAX_OWNER_DATES = 4_096
        private const val MAX_ARTIFACTS_PER_DAY = 4
        private const val MAX_ARTIFACTS = MAX_OWNER_DATES * MAX_ARTIFACTS_PER_DAY
        private const val MAX_ARTIFACT_BYTES = 8_388_608
        private const val MAX_TOTAL_ARTIFACT_BYTES = 33_554_432L
        private val OPERATION_ID = Regex("[A-Za-z0-9._-]{1,128}")
        private val OPAQUE_ID = Regex("[A-Za-z0-9._:-]{1,256}")
        private val MEDIA_TYPE = Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+(?:; charset=utf-8)?")
        private val SHA256 = Regex("[0-9a-f]{64}")
        private val DATE = Regex("\\d{4}-\\d{2}-\\d{2}")

        private fun syncDirectoryOnAndroid(directory: File): Boolean = try {
            val descriptor = android.system.Os.open(
                directory.absolutePath,
                android.system.OsConstants.O_RDONLY,
                0,
            )
            try {
                android.system.Os.fsync(descriptor)
            } finally {
                android.system.Os.close(descriptor)
            }
            true
        } catch (_: Exception) {
            false
        }
    }
}

internal fun scheduledFolderImmutablePlanSha256(
    journal: ScheduledFolderExportJournal,
): String {
    val digest = MessageDigest.getInstance("SHA-256")
    fun add(value: String) {
        val bytes = value.toByteArray(StandardCharsets.UTF_8)
        digest.update(
            byteArrayOf(
                (bytes.size ushr 24).toByte(),
                (bytes.size ushr 16).toByte(),
                (bytes.size ushr 8).toByte(),
                bytes.size.toByte(),
            ),
        )
        digest.update(bytes)
    }
    add(journal.schema)
    add(journal.version.toString())
    add(journal.operationId)
    add(journal.folderUri)
    add(journal.settingsSnapshotSha256)
    add(journal.enginePinJson)
    journal.ownerDates.forEach(::add)
    journal.days.forEach { day ->
        add(day.ownerDate)
        day.artifacts.forEach { artifact ->
            add(artifact.artifactId)
            add(artifact.relativePath)
            add(artifact.stagingRelativePath)
            add(artifact.mediaType)
            add(artifact.writeMode)
            add(artifact.byteCount.toString())
            add(artifact.sha256)
        }
    }
    journal.captureFailures.forEach { failure ->
        add(failure.ownerDate)
        add(failure.reason)
    }
    return digest.digest().joinToString("") { byte ->
        (byte.toInt() and 0xff).toString(16).padStart(2, '0')
    }
}

internal fun sha256Hex(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256")
    .digest(bytes)
    .joinToString("") { byte -> (byte.toInt() and 0xff).toString(16).padStart(2, '0') }
