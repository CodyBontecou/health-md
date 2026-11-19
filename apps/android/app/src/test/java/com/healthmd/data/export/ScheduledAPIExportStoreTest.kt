package com.healthmd.data.export

import android.content.Context
import com.google.common.truth.Truth.assertThat
import com.healthmd.domain.exportengine.ExportEngineMode
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.FailedDateDetail
import io.mockk.every
import io.mockk.mockk
import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.BasicFileAttributes
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import java.time.LocalDate
import kotlinx.coroutines.test.runTest
import org.junit.Test

class ScheduledAPIExportStoreTest {
    @Test
    fun exactBodiesAndAcknowledgedFrontierSurviveStoreRecreation() = runTest {
        val root = Files.createTempDirectory("scheduled-api-store-test").toFile()
        try {
            val context = mockk<Context> { every { noBackupFilesDir } returns root }
            val firstStore = FileAPIExportOperationStore(context)
            val operation = operation()

            firstStore.create(operation)
            firstStore.acknowledge(operation.operationId, expectedFrontier = 0)

            val loaded = FileAPIExportOperationStore(context).load(operation.operationId)!!
            assertThat(loaded.acknowledgedBatchCount).isEqualTo(1)
            assertThat(loaded.batches.map { it.ownerDates })
                .containsExactly(listOf(first, second), listOf(third)).inOrder()
            assertThat(loaded.batches[0].bytes).isEqualTo("Café 🫀".encodeToByteArray())
            assertThat(loaded.batches[1].bytes).isEqualTo("second".encodeToByteArray())
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun conflictingCreateAndSkippedFrontierFailClosed() = runTest {
        val root = Files.createTempDirectory("scheduled-api-store-conflict-test").toFile()
        try {
            val context = mockk<Context> { every { noBackupFilesDir } returns root }
            val store = FileAPIExportOperationStore(context)
            val operation = operation()
            store.create(operation)

            var conflict: Throwable? = null
            try {
                store.create(operation(bytes = "changed".encodeToByteArray()))
            } catch (error: Throwable) {
                conflict = error
            }
            assertThat(conflict).isInstanceOf(IllegalArgumentException::class.java)

            var skipped: Throwable? = null
            try {
                store.acknowledge(operation.operationId, expectedFrontier = 1)
            } catch (error: Throwable) {
                skipped = error
            }
            assertThat(skipped).isInstanceOf(IllegalArgumentException::class.java)
            assertThat(store.load(operation.operationId)!!.acknowledgedBatchCount).isEqualTo(0)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun corruptedBodyHashNeverReturnsPreparedBytes() = runTest {
        val root = Files.createTempDirectory("scheduled-api-store-corrupt-test").toFile()
        try {
            val context = mockk<Context> { every { noBackupFilesDir } returns root }
            val store = FileAPIExportOperationStore(context)
            val operation = operation()
            store.create(operation)
            root.walkTopDown().first { it.isFile && it.name.startsWith("body-") }
                .writeBytes("tampered".encodeToByteArray())

            var failure: Throwable? = null
            try {
                store.load(operation.operationId)
            } catch (error: Throwable) {
                failure = error
            }
            assertThat(failure).isInstanceOf(IllegalArgumentException::class.java)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun concreteDispositionPreservesExistingFrontierBytesAndRejectsConflictsOrCorruption() = runTest {
        val root = Files.createTempDirectory("scheduled-api-create-disposition").toFile()
        try {
            val context = mockk<Context> { every { noBackupFilesDir } returns root }
            val store = FileAPIExportOperationStore(context)
            val input = operation()
            assertThat(store.createWithDisposition(input)).isEqualTo(APIExportCreationDisposition.CREATED)
            assertThat(store.load(input.operationId)!!.acknowledgedBatchCount).isEqualTo(0)
            store.acknowledge(input.operationId, expectedFrontier = 0)
            val before = fileState(root)
            // Original input still has frontier0. Idempotent create cannot reset the stored1.
            assertThat(store.createWithDisposition(input)).isEqualTo(APIExportCreationDisposition.ALREADY_PRESENT)
            assertThat(store.load(input.operationId)!!.acknowledgedBatchCount).isEqualTo(1)
            assertThat(fileState(root)).isEqualTo(before)
            // Sequential recreation uses the installed journal, never a new-create promise.
            val reopened = FileAPIExportOperationStore(context)
            assertThat(reopened.createWithDisposition(input)).isEqualTo(APIExportCreationDisposition.ALREADY_PRESENT)
            assertThat(reopened.load(input.operationId)!!.acknowledgedBatchCount).isEqualTo(1)
            assertThat(fileState(root)).isEqualTo(before)
            var conflict: Throwable? = null
            try { store.createWithDisposition(operation(bytes = "changed".encodeToByteArray())) }
            catch (error: Throwable) { conflict = error }
            assertThat(conflict).isInstanceOf(IllegalArgumentException::class.java)
            assertThat(fileState(root)).isEqualTo(before)

            root.walkTopDown().first { it.isFile && it.name.startsWith("body-") }
                .writeBytes("tampered".encodeToByteArray())
            val corrupt = fileState(root)
            var failure: Throwable? = null
            try { store.createWithDisposition(input) }
            catch (error: Throwable) { failure = error }
            assertThat(failure).isInstanceOf(IllegalArgumentException::class.java)
            assertThat(fileState(root)).isEqualTo(corrupt)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun concurrentCreatesOnSameConcreteOwnerReportOnlyOneCreation() = runTest {
        val root = Files.createTempDirectory("scheduled-api-create-concurrent").toFile()
        try {
            val context = mockk<Context> { every { noBackupFilesDir } returns root }
            val store = FileAPIExportOperationStore(context)
            val input = operation()
            val start = CompletableDeferred<Unit>()
            val requests = List(2) {
                async(Dispatchers.Default) { start.await(); store.createWithDisposition(input) }
            }
            start.complete(Unit)
            assertThat(requests.awaitAll()).containsExactly(
                APIExportCreationDisposition.CREATED, APIExportCreationDisposition.ALREADY_PRESENT,
            )
            val loaded = store.load(input.operationId)!!
            assertThat(loaded.acknowledgedBatchCount).isEqualTo(0)
            assertThat(loaded.immutableContentEquals(input)).isTrue()
        } finally {
            root.deleteRecursively()
        }
    }

    private data class StoredFileState(
        val bytes: Long,
        val sha256: String,
        val modified: java.nio.file.attribute.FileTime,
        val key: Any?,
    )

    // Access time is intentionally excluded; idempotent create validates existing bytes by reading.
    private fun fileState(root: File): Map<String, StoredFileState> = root.walkTopDown()
        .filter { it.isFile }.associate { file ->
            val attributes = Files.readAttributes(file.toPath(), BasicFileAttributes::class.java)
            file.relativeTo(root).invariantSeparatorsPath to StoredFileState(
                attributes.size(), sha256Hex(file.readBytes()), attributes.lastModifiedTime(), attributes.fileKey(),
            )
        }

    private fun operation(bytes: ByteArray = "Café 🫀".encodeToByteArray()) =
        DurableAPIExportOperation(
            operationId = "11111111-2222-3333-4444-555555555555",
            destinationFingerprint = "a".repeat(64),
            mode = ExportEngineMode.rust,
            enginePinJson = null,
            settingsSnapshotJson = "snapshot-v1",
            requestedDates = listOf(first, second, third),
            recordDates = setOf(first, third),
            captureFailures = listOf(FailedDateDetail(second, ExportFailureReason.NO_HEALTH_DATA)),
            batches = listOf(
                DurableAPIExportBatch(
                    index = 0,
                    relativePath = "api/request-0000.json",
                    ownerDates = listOf(first, second),
                    bytes = bytes,
                ),
                DurableAPIExportBatch(
                    index = 1,
                    relativePath = "api/request-0001.json",
                    ownerDates = listOf(third),
                    bytes = "second".encodeToByteArray(),
                ),
            ),
        )

    private companion object {
        val first: LocalDate = LocalDate.of(2026, 7, 24)
        val second: LocalDate = first.plusDays(1)
        val third: LocalDate = second.plusDays(1)
    }
}
