package com.healthmd.migration.plannerconformance

import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.PackageManager
import android.content.res.AssetFileDescriptor
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.os.RemoteException
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.system.Os
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.data.storage.FileExportManager
import java.io.FileNotFoundException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.security.MessageDigest
import java.util.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DurableFolderResolverTest {
    @Test fun realDurableManagerFindsPublishedCsvAfterWrappedRenameReplyIsLost() {
        check(Build.VERSION.SDK_INT >= 29) { "Wrapped ContentResolver requires API 29" }
        val base = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.PACKAGE, base.packageName)
        assertEquals(PackageManager.PERMISSION_DENIED, base.checkSelfPermission(android.Manifest.permission.INTERNET))
        val scratch = Files.createTempDirectory(base.noBackupFilesDir.toPath(), "frozen-v4-durable-resolver-")
        try {
            val fresh = ClosedDurableTree(base, scratch, mayMutate = true)
            val tree = fresh.tree.toString()
            val manager = FileExportManager(fresh.context)
            assertEquals(FileExportManager.DurableFileInspection.Missing,
                manager.inspectDurableFile(tree, frozen.last().relativePath))
            val wrongTree = fresh.tree.buildUpon().authority("invalid.synthetic.foreign").build().toString()
            assertEquals(FileExportManager.DurableFileInspection.Unavailable,
                manager.inspectDurableFile(wrongTree, frozen.last().relativePath))
            assertNull(manager.bindDurableFile(tree, "../outside.csv", "text/csv"))
            assertTrue(fresh.mutations.isEmpty())
            val identities = linkedMapOf<FrozenArtifact, Pair<Long, Long>>()
            for (artifact in frozen) {
                assertEquals(FileExportManager.DurableFileInspection.Missing,
                    manager.inspectDurableFile(tree, artifact.relativePath))
                val bound = requireNotNull(manager.bindDurableFile(tree, artifact.stagingRelativePath,
                    artifact.mime, requireMissing = true)) { "Wrapped create failed for " + artifact.name }
                assertEquals(artifact.documentId, bound.documentId)
                val stage = fresh.file(artifact.stageName)
                identities[artifact] = identity(stage)
                assertEquals(0L, Files.size(stage))
                assertNull(manager.bindDurableFile(tree, artifact.stagingRelativePath, artifact.mime, requireMissing = true))
                assertFalse(manager.overwriteDurableBoundFile(tree, artifact.stagingRelativePath, "wrong-document", artifact.bytes))
                assertNull(manager.renameDurableBoundFile(tree, artifact.stagingRelativePath, artifact.relativePath, "wrong-document"))
                assertTrue(manager.overwriteDurableBoundFile(tree, artifact.stagingRelativePath, bound.documentId, artifact.bytes))
                assertEquals(identities.getValue(artifact), identity(stage))
                assertFound(artifact, manager.inspectDurableFile(tree, artifact.stagingRelativePath))
                val result = manager.renameDurableBoundFile(tree, artifact.stagingRelativePath, artifact.relativePath, bound.documentId)
                if (artifact == frozen.last()) {
                    assertNull("Final CSV rename was published before the resolver lost its reply", result)
                    assertEquals(1, fresh.lostReplies)
                } else {
                    assertNotNull(result)
                    assertEquals(bound.documentId, requireNotNull(result).documentId)
                }
                assertEquals(FileExportManager.DurableFileInspection.Missing,
                    manager.inspectDurableFile(tree, artifact.stagingRelativePath))
                assertEquals(identities.getValue(artifact), identity(fresh.file(artifact.name)))
            }
            assertEquals(listOf("mkdir:health") + frozen.flatMap {
                listOf("create:" + it.stageName, "wt:" + it.documentId, "rename:" + it.documentId + ":" + it.name)
            }, fresh.mutations)
            assertEquals(frozen.map { it.documentId }, fresh.reads)

            // Reconstruct the closed resolver and manager with read-only authority over the
            // same isolated directory. No backing row/ID map transfers between instances.
            val reopened = ClosedDurableTree(base, scratch, mayMutate = false)
            val reader = FileExportManager(reopened.context)
            for (artifact in frozen) {
                assertEquals(FileExportManager.DurableFileInspection.Missing,
                    reader.inspectDurableFile(tree, artifact.stagingRelativePath))
                assertFound(artifact, reader.inspectDurableFile(tree, artifact.relativePath))
                assertEquals(identities.getValue(artifact), identity(reopened.file(artifact.name)))
            }
            assertEquals(frozen.map { it.documentId }, reopened.reads)
            assertEquals(emptyList<String>(), reopened.mutations)
            assertEquals(0, reopened.lostReplies)
            fresh.assertRefusesForeignCalls()
            reopened.assertRefusesForeignCalls()
            Files.newDirectoryStream(scratch).use { assertEquals(setOf(scratch.resolve("health")), it.toSet()) }
            Files.newDirectoryStream(scratch.resolve("health")).use {
                assertEquals(frozen.map { artifact -> scratch.resolve("health").resolve(artifact.name) }.toSet(), it.toSet())
            }
        } finally {
            val folder = scratch.resolve("health")
            if (Files.isDirectory(folder, NOFOLLOW_LINKS)) {
                for (artifact in frozen) {
                    Files.deleteIfExists(folder.resolve(artifact.stageName))
                    Files.deleteIfExists(folder.resolve(artifact.name))
                }
                Files.delete(folder)
            }
            Files.delete(scratch)
        }
    }

    private fun assertFound(artifact: FrozenArtifact, result: FileExportManager.DurableFileInspection) {
        assertTrue("Wrapped read did not return a native Found descriptor", result is FileExportManager.DurableFileInspection.Found)
        result as FileExportManager.DurableFileInspection.Found
        assertEquals(artifact.documentId, result.documentId)
        assertEquals(artifact.length, result.content.size)
        assertEquals(artifact.digest, sha(result.content))
        assertArrayEquals(artifact.bytes, result.content)
    }
}

private class ClosedDurableTree(base: Context, private val root: Path, private val mayMutate: Boolean) {
    private val health = root.resolve("health")
    private val rootIdentity = identity(root)
    val tree: Uri = DocumentsContract.buildTreeDocumentUri(AUTHORITY, ROOT)
    private val folderUri = document(FOLDER)
    private val rootChildren = DocumentsContract.buildChildDocumentsUriUsingTree(tree, ROOT)
    private val folderChildren = DocumentsContract.buildChildDocumentsUriUsingTree(tree, FOLDER)
    private val changed = mutableListOf<String>()
    private val openedReads = mutableListOf<String>()
    val mutations: List<String> get() = changed.toList()
    val reads: List<String> get() = openedReads.toList()
    var lostReplies: Int = 0
        private set

    private val provider = object : ContentProvider() {
        override fun onCreate(): Boolean = denied()
        override fun insert(uri: Uri, values: ContentValues?): Uri? = denied()
        override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = denied()
        override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int =
            denied()
        override fun getType(uri: Uri): String? = denied()

        override fun query(
            uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?,
            sortOrder: String?,
        ): Cursor {
            if (selection != null || selectionArgs != null || sortOrder != null) denied()
            return children(uri, projection)
        }

        override fun query(
            uri: Uri, projection: Array<out String>?, queryArgs: Bundle?, cancellationSignal: CancellationSignal?,
        ): Cursor {
            if (queryArgs != null && !queryArgs.isEmpty) denied()
            cancellationSignal?.throwIfCanceled()
            return children(uri, projection)
        }

        override fun call(method: String, arg: String?, extras: Bundle?): Bundle? = denied()
        override fun call(authority: String, method: String, arg: String?, extras: Bundle?): Bundle? {
            requireRoot()
            if (authority != AUTHORITY || arg != null || extras == null || !mayMutate) denied()
            return when (method) {
                "android:createDocument" -> create(extras)
                "android:renameDocument" -> rename(extras)
                else -> denied()
            }
        }

        override fun openAssetFile(uri: Uri, mode: String): AssetFileDescriptor = open(uri, mode)
        override fun openAssetFile(uri: Uri, mode: String, signal: CancellationSignal?): AssetFileDescriptor {
            signal?.throwIfCanceled()
            return open(uri, mode)
        }

        override fun openTypedAssetFile(uri: Uri, mimeTypeFilter: String, opts: Bundle?, signal: CancellationSignal?):
            AssetFileDescriptor = denied()
    }
    private val resolver = ContentResolver.wrap(provider)
    val context: Context = object : ContextWrapper(base) {
        override fun getContentResolver(): ContentResolver = resolver
    }

    fun file(name: String): Path {
        requireRoot()
        if (!Files.isDirectory(health, NOFOLLOW_LINKS) || frozen.none { it.name == name || it.stageName == name }) denied()
        return health.resolve(name)
    }

    fun assertRefusesForeignCalls() {
        val counts = listOf(changed.size, openedReads.size, lostReplies)
        val calls: List<() -> Bundle?> = listOf(
            { resolver.call(AUTHORITY, "android:deleteDocument", null, Bundle()) },
            { resolver.call("invalid.synthetic.foreign", "android:createDocument", null, Bundle()) },
            { resolver.call(AUTHORITY, "android:createDocument", null, Bundle().apply {
                putParcelable(EXTRA_URI, folderUri)
                putString(Document.COLUMN_MIME_TYPE, "text/csv")
                putString(Document.COLUMN_DISPLAY_NAME, "foreign.csv")
            }) },
        )
        for (call in calls) assertTrue(runCatching(call).exceptionOrNull() is FileNotFoundException)
        val invalidOpen = runCatching { resolver.openOutputStream(document(frozen.last().documentId), "wa")?.close() }
        assertTrue(invalidOpen.exceptionOrNull() is FileNotFoundException)
        assertEquals(counts, listOf(changed.size, openedReads.size, lostReplies))
    }

    private fun requireRoot() {
        if (!Files.isDirectory(root, NOFOLLOW_LINKS) || identity(root) != rootIdentity) denied()
    }

    private fun document(id: String) = DocumentsContract.buildDocumentUriUsingTree(tree, id)

    private fun children(uri: Uri, projection: Array<out String>?): Cursor {
        requireRoot()
        if (projection?.toList() != COLUMNS || (uri != rootChildren && uri != folderChildren)) denied()
        return MatrixCursor(COLUMNS.toTypedArray()).apply {
            if (uri == rootChildren) {
                if (Files.isDirectory(health, NOFOLLOW_LINKS)) addRow(arrayOf(FOLDER, "health", Document.MIME_TYPE_DIR))
                else requireAbsent(health)
            } else {
                if (!Files.isDirectory(health, NOFOLLOW_LINKS)) denied()
                for (artifact in frozen) {
                    val active = presentName(artifact) ?: continue
                    addRow(arrayOf(artifact.documentId, active, artifact.mime))
                }
            }
        }
    }

    private fun presentName(artifact: FrozenArtifact): String? {
        val staging = file(artifact.stageName)
        val final = file(artifact.name)
        val hasStage = Files.isRegularFile(staging, NOFOLLOW_LINKS)
        val hasFinal = Files.isRegularFile(final, NOFOLLOW_LINKS)
        if (hasStage && hasFinal) denied()
        if (!hasStage) requireAbsent(staging)
        if (!hasFinal) requireAbsent(final)
        return when {
            hasStage -> artifact.stageName
            hasFinal -> artifact.name
            else -> null
        }
    }

    @Suppress("DEPRECATION")
    private fun uriOf(extras: Bundle): Uri =
        (extras.getParcelable<Uri>(EXTRA_URI) ?: denied())

    private fun requireAbsent(path: Path) {
        if (!Files.notExists(path, NOFOLLOW_LINKS)) denied()
    }

    private fun reply(uri: Uri) = Bundle().apply { putParcelable(EXTRA_URI, uri) }

    private fun create(extras: Bundle): Bundle {
        if (extras.keySet() != setOf(EXTRA_URI, Document.COLUMN_MIME_TYPE, Document.COLUMN_DISPLAY_NAME)) denied()
        val parent = uriOf(extras)
        val name = extras.getString(Document.COLUMN_DISPLAY_NAME)
        val mime = extras.getString(Document.COLUMN_MIME_TYPE)
        if (parent == document(ROOT) && name == "health" && mime == Document.MIME_TYPE_DIR) {
            requireAbsent(health)
            Files.createDirectory(health)
            changed += "mkdir:health"
            return reply(folderUri)
        }
        if (parent != folderUri) denied()
        val artifact = frozen.singleOrNull { it.stageName == name && it.mime == mime } ?: denied()
        if (presentName(artifact) != null) denied()
        Files.createFile(file(artifact.stageName))
        changed += "create:" + artifact.stageName
        return reply(document(artifact.documentId))
    }

    private fun rename(extras: Bundle): Bundle {
        if (extras.keySet() != setOf(EXTRA_URI, Document.COLUMN_DISPLAY_NAME)) denied()
        val uri = uriOf(extras)
        val artifact = frozen.singleOrNull { document(it.documentId) == uri && it.name == extras.getString(Document.COLUMN_DISPLAY_NAME) }
            ?: denied()
        if (presentName(artifact) != artifact.stageName) denied()
        val staging = file(artifact.stageName)
        val target = file(artifact.name)
        requireAbsent(target)
        val old = identity(staging)
        Files.move(staging, target)
        check(identity(target) == old) { "Synthetic rename must preserve the inode and device" }
        changed += "rename:" + artifact.documentId + ":" + artifact.name
        if (artifact == frozen.last()) {
            check(lostReplies == 0)
            lostReplies++
            throw RemoteException("Synthetic final CSV response lost after publication")
        }
        return reply(uri)
    }

    private fun open(uri: Uri, mode: String): AssetFileDescriptor {
        val artifact = frozen.singleOrNull { document(it.documentId) == uri } ?: denied()
        val name = presentName(artifact) ?: denied()
        val descriptorMode = when {
            mode == "r" -> ParcelFileDescriptor.MODE_READ_ONLY
            mode == "wt" && mayMutate && name == artifact.stageName && ("wt:" + artifact.documentId) !in changed ->
                ParcelFileDescriptor.MODE_WRITE_ONLY or ParcelFileDescriptor.MODE_TRUNCATE
            else -> denied()
        }
        val descriptor = ParcelFileDescriptor.open(file(name).toFile(), descriptorMode)
        if (mode == "r") openedReads += artifact.documentId else changed += "wt:" + artifact.documentId
        return AssetFileDescriptor(descriptor, 0, AssetFileDescriptor.UNKNOWN_LENGTH)
    }

    private fun denied(): Nothing = throw FileNotFoundException("outside the closed synthetic v4 document tree")

    companion object {
        private const val AUTHORITY = "com.healthmd.migration.plannerconformance.synthetic.durablev4"
        private const val ROOT = "owned-root"
        private const val FOLDER = "owned-health-directory"
        private const val EXTRA_URI = "uri"
        private val COLUMNS = listOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
    }
}

private fun identity(path: Path): Pair<Long, Long> = Os.lstat(path.toString()).let { it.st_dev to it.st_ino }

private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
    .joinToString("") { "%02x".format(it.toInt() and 255) }

private class FrozenArtifact(
    val name: String,
    val stageName: String,
    val documentId: String,
    val mime: String,
    val length: Int,
    val digest: String,
    base64: String,
) {
    val relativePath: String get() = "health/" + name
    val stagingRelativePath: String get() = "health/" + stageName
    private val frozenBytes = Base64.getDecoder().decode(base64).also {
        require(it.size == length && sha(it) == digest)
    }
    val bytes: ByteArray get() = frozenBytes.copyOf()
}

private val frozen = listOf(
    FrozenArtifact("2026-03-15.md", ".2026-03-15.md.healthmd-f8e82137a0f55a9f52f84a1f.pending", "document-1",
        "text/markdown; charset=utf-8", 118, "c73af937c466f2968fca8af6935105622839fdb6b640cbae18297024738ee031",
        "LS0tCmRhdGU6IDIwMjYtMDMtMTUKdHlwZTogaGVhbHRoLWRhdGEKc3RlcHM6IDEyMzQKLS0tCgojIEhlYWx0aCBEYXRhIOKAlCAyMDI2LTAzLTE1CgojIyBBY3Rpdml0eQoKLSAqKlN0ZXBzOioqIDEsMjM0Cg=="),
    FrozenArtifact("2026-03-15-bases.md", ".2026-03-15-bases.md.healthmd-ef291b5e0c7f0f28adc40385.pending", "document-2",
        "text/markdown; charset=utf-8", 55, "e0705e23b7e81a6a8104c31415a96b5ff6652d490e759181adb07ceb4a8ba4f8",
        "LS0tCmRhdGU6IDIwMjYtMDMtMTUKdHlwZTogaGVhbHRoLWRhdGEKc3RlcHM6IDEyMzQKLS0tCg=="),
    FrozenArtifact("2026-03-15.json", ".2026-03-15.json.healthmd-52be9971b43dda0683910454.pending", "document-3",
        "application/json", 125, "c3d3839b4e1f3b95e437cb5858aa0ca14434a74cdd67c9ab7997ef0546eed69d",
        "ewogICAgImRhdGUiOiAiMjAyNi0wMy0xNSIsCiAgICAidHlwZSI6ICJoZWFsdGgtZGF0YSIsCiAgICAidW5pdHMiOiAibWV0cmljIiwKICAgICJhY3Rpdml0eSI6IHsKICAgICAgICAic3RlcHMiOiAxMjM0CiAgICB9Cn0="),
    FrozenArtifact("2026-03-15.csv", ".2026-03-15.csv.healthmd-8519b4a70ae0866c8c3103f4.pending", "document-4",
        "text/csv; charset=utf-8", 80, "1226deef413fdf6d3b4eb730b2f41717e64924038b0c7c01290a26059ec3d1b7",
        "RGF0ZSxDYXRlZ29yeSxNZXRyaWMsVmFsdWUsVW5pdCxUaW1lc3RhbXAKMjAyNi0wMy0xNSxBY3Rpdml0eSxTdGVwcywxMjM0LGNvdW50LAo="),
)
