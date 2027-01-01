package com.healthmd.data.scheduler.incremental

import android.content.Context
import android.util.AtomicFile
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import java.security.MessageDigest
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class IncrementalExportProfileRecord(
    val committed: IncrementalExportCommittedState? = null,
    val staged: Staged? = null,
    val lastSummary: IncrementalRunSummary? = null,
) {
    /** A planned run's next state, saved with its occurrence id and promoted only by [commit][IncrementalScheduledExportStore.commit]. */
    @Serializable
    data class Staged(
        val operationId: String,
        val fingerprint: String,
        val windowEpochDays: List<Long>,
        val summary: IncrementalRunSummary,
        /** Null when Health Connect could not report changes: the committed state then stays. */
        val state: IncrementalExportCommittedState? = null,
    )
}

/**
 * Per-profile incremental export state (iOS `IncrementalScheduledExportStore`): one file per
 * profile in app-private storage that Android never backs up, because tokens belong to this
 * device's Health Connect.
 *
 * A failed or interrupted run leaves the committed state alone, so the next run finds the same
 * changes again. An unreadable file reads as no state, which makes the next run a full export.
 */
@Singleton
class IncrementalScheduledExportStore(private val directory: File) {
    @Inject
    constructor(@ApplicationContext context: Context) :
        this(File(context.noBackupFilesDir, "incremental_scheduled_export"))

    private val json = Json { ignoreUnknownKeys = true }
    private val mutex = Mutex()
    private val _revision = MutableStateFlow(0)

    /** Changes whenever a profile's saved state does. */
    val revision: StateFlow<Int> = _revision.asStateFlow()

    suspend fun record(profileId: String): IncrementalExportProfileRecord = locked { read(profileId) }

    suspend fun stage(profileId: String, staged: IncrementalExportProfileRecord.Staged) = locked {
        write(profileId, read(profileId).copy(staged = staged))
    }

    /** Promotes the staged state when it belongs to [operationId]. */
    suspend fun commit(profileId: String, operationId: String) = locked {
        val record = read(profileId)
        val staged = record.staged?.takeIf { it.operationId == operationId } ?: return@locked
        write(profileId, IncrementalExportProfileRecord(staged.state ?: record.committed, null, staged.summary))
    }

    /** "Re-export everything": the next run exports the whole window. */
    suspend fun reset(profileId: String) = locked {
        val record = read(profileId)
        if (record.committed != null || record.staged != null) {
            write(profileId, IncrementalExportProfileRecord(lastSummary = record.lastSummary))
        }
    }

    suspend fun remove(profileId: String) = locked {
        file(profileId).delete()
        _revision.update { it + 1 }
    }

    private suspend fun <T> locked(block: () -> T): T = withContext(Dispatchers.IO) { mutex.withLock { block() } }

    /** Profile ids are hashed, so an imported one can never name a path. */
    private fun file(profileId: String) = AtomicFile(File(directory, "${sha256(profileId)}.json"))

    private fun read(profileId: String): IncrementalExportProfileRecord {
        val record = runCatching {
            json.decodeFromString<IncrementalExportProfileRecord>(file(profileId).readFully().decodeToString())
        }.getOrDefault(IncrementalExportProfileRecord())
        fun usable(state: IncrementalExportCommittedState?) =
            state == null || state.version == IncrementalExportCommittedState.CURRENT_VERSION
        return record.copy(
            committed = record.committed.takeIf(::usable),
            staged = record.staged?.takeIf { usable(it.state) },
        )
    }

    private fun write(profileId: String, record: IncrementalExportProfileRecord) {
        directory.mkdirs()
        val target = file(profileId)
        val stream = target.startWrite()
        try {
            stream.write(json.encodeToString(IncrementalExportProfileRecord.serializer(), record).encodeToByteArray())
            target.finishWrite(stream)
        } catch (error: Throwable) {
            target.failWrite(stream)
            throw error
        }
        _revision.update { it + 1 }
    }
}

internal fun sha256(value: String): String = MessageDigest.getInstance("SHA-256")
    .digest(value.encodeToByteArray()).joinToString("") { "%02x".format(it) }
