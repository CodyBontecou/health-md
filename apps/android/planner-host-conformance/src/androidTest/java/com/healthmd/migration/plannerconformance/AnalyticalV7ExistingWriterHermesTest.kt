package com.healthmd.migration.plannerconformance

import android.Manifest
import android.app.Application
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
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.system.Os
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.storage.FileExportManager
import com.healthmd.domain.exportengine.NativeTypeScriptDailyShadowPlanner
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.HealthData
import java.io.FileNotFoundException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.Path
import java.security.MessageDigest
import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AnalyticalV7ExistingWriterHermesTest {
    @Test fun nativeAppendPublishesThenMatchesPackagedHermes() = verify(FileExportManager.WriteMode.APPEND)
    @Test fun nativeUpdatePublishesThenMatchesPackagedHermes() = verify(FileExportManager.WriteMode.UPDATE)

    private fun verify(mode: FileExportManager.WriteMode) {
        val base = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.PACKAGE, base.packageName)
        assertEquals(Application::class.java, base.applicationContext.javaClass)
        assertEquals(PackageManager.PERMISSION_DENIED, base.checkSelfPermission(Manifest.permission.INTERNET))

        val data = fixture(base, "android-v7-four-format-native-preview-v1.json", 60830,
            "99921d3a2f0ccbb78a5fd84dac1b3e57143b4929360b141f5d959f7e56f0ef27")
        val destination = fixture(base, "android-v7-existing-folder-modes-native-v1.json", 9683,
            "72cb822d09ba11faaa2c1e99d9a81f67ed7fe91567eaf845d3a83fb9af7ff297")
        val reference = destination.getValue("cases").jsonObject.getValue(mode.name.lowercase()).jsonObject
        val settingsWire = wire(reference, "settings")
        val captureWire = wire(data, "capture")
        val settings = Json.decodeFromString(ExportSettings.serializer(), settingsWire)
        val capture = Json.decodeFromString(HealthData.serializer(), captureWire)
        assertEquals(mode.name, settings.writeMode.name)
        val keys = listOf("markdown", "bases", "json", "csv")
        val names = keys.zip(listOf("${capture.date}.md", "${capture.date}-bases.md", "${capture.date}.json", "${capture.date}.csv")).toMap()
        val seeds = keys.associateWith { wire(destination.getValue("destination").jsonObject, it) }
        val scratch = Files.createTempDirectory(base.noBackupFilesDir.toPath(), "analytical-v7-owned-writer-")
        try {
            val synthetic = ClosedV7ExistingTree(base, scratch, names, seeds)
            val manager = FileExportManager(synthetic.context)
            val customization = settings.formatCustomization
            val detail = settings.exportDetailSelection()
            val formats = settings.selectedExportFormats.sortedBy { it.ordinal }
            assertEquals(listOf(ExportFormat.MARKDOWN, ExportFormat.OBSIDIAN_BASES, ExportFormat.JSON, ExportFormat.CSV), formats)
            val published = keys.zip(formats).associate { (key, format) ->
                val payload = when (format) {
                    ExportFormat.MARKDOWN -> MarkdownExporter().export(capture, settings.includeMetadata,
                        settings.groupByCategory, customization, detail = detail)
                    ExportFormat.OBSIDIAN_BASES -> ObsidianBasesExporter().export(capture, customization)
                    ExportFormat.JSON -> JsonExporter().export(capture, customization, detail = detail)
                    ExportFormat.CSV -> CsvExporter().export(capture, customization, detail = detail)
                }
                val filename = names.getValue(key)
                val result = manager.writeFileCapturingPublication(synthetic.tree.toString(), "health",
                    filename.substringBeforeLast('.'), format.fileExtension, payload, mode)
                assertTrue(result.succeeded)
                val merge = checkNotNull(result.publication)
                assertEquals(seeds.getValue(key), merge.baseline)
                assertArrayEquals(merge.content.encodeToByteArray(), synthetic.contents(key))
                val output = reference.getValue("outputs").jsonObject.getValue(key).jsonObject
                assertEquals(output.getValue("bytes").jsonPrimitive.int, synthetic.contents(key).size)
                assertEquals(output.getValue("sha256").jsonPrimitive.content, sha(synthetic.contents(key)))
                key to merge
            }
            val exactOpens = keys.flatMap { listOf("r:$it", "wt:$it") }
            assertEquals(exactOpens, synthetic.opens)
            synthetic.assertIdentitiesAndSentinel()

            val host = QualifiedAnalyticalV7FolderShadow.hostFactory(base).create()
            try {
                val transport = NativeTypeScriptDailyShadowPlanner.Transport(host)
                fun frame(text: String) = Base64.getEncoder().encodeToString(text.encodeToByteArray())
                assertEquals(JsonNull, transport.call("acceptV7BodyPreviewSettings", chunk = frame(settingsWire)))
                for ((key, merge) in published) {
                    assertEquals(JsonNull, transport.call("acceptV7FolderBaseline", "format" to JsonPrimitive(key),
                        "present" to JsonPrimitive(true), chunk = frame(checkNotNull(merge.baseline))))
                }
                val response = transport.call("renderV7FolderDestinationPreview", chunk = frame(captureWire)).jsonObject
                assertEquals(keys, response.keys.toList())
                for ((key, merge) in published) assertEquals(frame(merge.content), response.getValue(key).jsonPrimitive.content)
                assertEquals(JsonNull, transport.call("disposeSession"))
            } finally {
                host.close()
            }
            assertEquals(exactOpens, synthetic.opens)
            synthetic.assertIdentitiesAndSentinel()
        } finally {
            check(scratch.toFile().deleteRecursively())
        }
    }

    private fun fixture(context: Context, name: String, length: Int, digest: String): JsonObject {
        val bytes = context.assets.open(name).use { it.readBytes() }
        assertEquals(length, bytes.size)
        assertEquals(digest, sha(bytes))
        return Json.parseToJsonElement(bytes.decodeToString()).jsonObject
    }

    private fun wire(fixture: JsonObject, key: String) =
        fixture.getValue(key).jsonObject.getValue("utf8").jsonPrimitive.content

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it) }
}

/** Local wrapped provider. Only the exact seeded files and two native stream modes are addressable. */
private class ClosedV7ExistingTree(base: Context, root: Path, names: Map<String, String>, seeds: Map<String, String>) {
    val tree: Uri = DocumentsContract.buildTreeDocumentUri("com.healthmd.synthetic.v7.writer", "root")
    private val rootChildren = DocumentsContract.buildChildDocumentsUriUsingTree(tree, "root")
    private val folderChildren = DocumentsContract.buildChildDocumentsUriUsingTree(tree, "owned-health")
    private val files = names.mapValues { (key, _) -> Files.write(root.resolve(key), seeds.getValue(key).encodeToByteArray()) }
    private val sentinel = Files.write(root.resolve("unrelated"), "independent synthetic file".encodeToByteArray())
    private val identities = (files.values + listOf(sentinel)).associateWith(::identity)
    private val opened = mutableListOf<String>()
    val opens: List<String> get() = opened.toList()
    private val id = Document.COLUMN_DOCUMENT_ID
    private val name = Document.COLUMN_DISPLAY_NAME
    private val mime = Document.COLUMN_MIME_TYPE

    private val provider = object : ContentProvider() {
        override fun onCreate(): Boolean = denied()
        override fun getType(uri: Uri): String? = denied()
        override fun insert(uri: Uri, values: ContentValues?): Uri? = denied()
        override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = denied()
        override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = denied()
        override fun call(method: String, arg: String?, extras: Bundle?): Bundle? = denied()

        override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?,
            sortOrder: String?): Cursor {
            if (selection != null || selectionArgs != null || sortOrder != null) denied()
            return listing(uri, projection)
        }

        override fun query(uri: Uri, projection: Array<out String>?, queryArgs: Bundle?, signal: CancellationSignal?): Cursor {
            if (queryArgs != null && !queryArgs.isEmpty) denied()
            signal?.throwIfCanceled()
            return listing(uri, projection)
        }

        private fun listing(uri: Uri, projection: Array<out String>?): Cursor = when {
            uri == rootChildren && projection?.toList() == listOf(id, name, mime) ->
                MatrixCursor(arrayOf(id, name, mime)).apply {
                    addRow(arrayOf("owned-health", "health", Document.MIME_TYPE_DIR))
                }
            uri == folderChildren && projection?.toList() == listOf(id, name) ->
                MatrixCursor(arrayOf(id, name)).apply {
                    for ((key, filename) in names) addRow(arrayOf(key, filename))
                }
            else -> denied()
        }

        override fun openAssetFile(uri: Uri, mode: String): AssetFileDescriptor = open(uri, mode)
        override fun openAssetFile(uri: Uri, mode: String, signal: CancellationSignal?): AssetFileDescriptor {
            signal?.throwIfCanceled()
            return open(uri, mode)
        }

        override fun openTypedAssetFile(uri: Uri, mimeTypeFilter: String, opts: Bundle?, signal: CancellationSignal?):
            AssetFileDescriptor = denied()

        private fun open(uri: Uri, mode: String): AssetFileDescriptor {
            val key = files.keys.singleOrNull { DocumentsContract.buildDocumentUriUsingTree(tree, it) == uri } ?: denied()
            val path = files.getValue(key)
            if (identity(path) != identities.getValue(path)) denied()
            val descriptorMode = when (mode) {
                "r" -> ParcelFileDescriptor.MODE_READ_ONLY
                "wt" -> ParcelFileDescriptor.MODE_WRITE_ONLY or ParcelFileDescriptor.MODE_TRUNCATE
                else -> denied()
            }
            val descriptor = ParcelFileDescriptor.open(path.toFile(), descriptorMode)
            opened += "$mode:$key"
            return AssetFileDescriptor(descriptor, 0, AssetFileDescriptor.UNKNOWN_LENGTH)
        }
    }

    private val resolver = ContentResolver.wrap(provider)
    val context: Context = object : ContextWrapper(base) {
        override fun getContentResolver(): ContentResolver = resolver
    }

    fun contents(key: String): ByteArray = Files.readAllBytes(files.getValue(key))

    fun assertIdentitiesAndSentinel() {
        assertEquals(identities, identities.keys.associateWith(::identity))
        assertEquals("independent synthetic file", Files.readAllBytes(sentinel).decodeToString())
    }

    private fun identity(path: Path): Pair<Long, Long> {
        if (!Files.isRegularFile(path, NOFOLLOW_LINKS)) denied()
        return Os.lstat(path.toString()).let { it.st_dev to it.st_ino }
    }

    private fun denied(): Nothing = throw FileNotFoundException("outside the closed synthetic v7 document tree")
}
