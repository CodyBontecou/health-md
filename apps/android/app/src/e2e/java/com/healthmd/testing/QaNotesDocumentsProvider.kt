package com.healthmd.testing

import android.database.Cursor
import android.database.MatrixCursor
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract.Document
import android.provider.DocumentsContract.Root
import android.provider.DocumentsProvider
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException

/**
 * E2E-build-only document provider behind the synthetic "QA Notes" export folder
 * (`content://com.healthmd.testmode/tree/QA%20Notes`). It stores files under the e2e app's own
 * `filesDir/qa-notes`, so a UI test can export to a folder without the system folder picker and
 * browse the result in the Files app. Never part of the play, fdroid, debug or release builds.
 */
class QaNotesDocumentsProvider : DocumentsProvider() {
    private val rootDir: File
        get() = File(requireNotNull(context).filesDir, "qa-notes").apply { mkdirs() }

    override fun onCreate(): Boolean = true

    override fun queryRoots(projection: Array<String>?): Cursor {
        val cursor = MatrixCursor(projection ?: DEFAULT_ROOT_PROJECTION)
        cursor.newRow()
            .add(Root.COLUMN_ROOT_ID, ROOT_ID)
            .add(Root.COLUMN_DOCUMENT_ID, ROOT_DOCUMENT_ID)
            .add(Root.COLUMN_TITLE, ROOT_DOCUMENT_ID)
            .add(Root.COLUMN_FLAGS, Root.FLAG_SUPPORTS_CREATE or Root.FLAG_LOCAL_ONLY)
            .add(Root.COLUMN_ICON, android.R.drawable.ic_menu_save)
        return cursor
    }

    override fun queryDocument(documentId: String, projection: Array<String>?): Cursor {
        val cursor = MatrixCursor(projection ?: DEFAULT_DOCUMENT_PROJECTION)
        addRow(cursor, documentId)
        return cursor
    }

    override fun queryChildDocuments(parentDocumentId: String, projection: Array<String>?, sortOrder: String?): Cursor {
        val cursor = MatrixCursor(projection ?: DEFAULT_DOCUMENT_PROJECTION)
        fileFor(parentDocumentId).listFiles()?.sortedBy { it.name }?.forEach { addRow(cursor, idFor(it)) }
        return cursor
    }

    override fun openDocument(documentId: String, mode: String, signal: CancellationSignal?): ParcelFileDescriptor =
        ParcelFileDescriptor.open(fileFor(documentId), ParcelFileDescriptor.parseMode(mode))

    override fun createDocument(parentDocumentId: String, mimeType: String, displayName: String): String {
        val file = File(fileFor(parentDocumentId), displayName)
        if (mimeType == Document.MIME_TYPE_DIR) file.mkdirs() else file.createNewFile()
        return idFor(file)
    }

    override fun deleteDocument(documentId: String) {
        fileFor(documentId).deleteRecursively()
    }

    override fun renameDocument(documentId: String, displayName: String): String {
        val file = fileFor(documentId)
        val target = File(file.parentFile, displayName)
        if (!file.renameTo(target)) throw FileNotFoundException("rename failed")
        return idFor(target)
    }

    override fun isChildDocument(parentDocumentId: String, documentId: String): Boolean =
        documentId == parentDocumentId || documentId.startsWith("$parentDocumentId/")

    private fun addRow(cursor: MatrixCursor, documentId: String) {
        val file = fileFor(documentId)
        val mime = if (file.isDirectory) Document.MIME_TYPE_DIR else mimeFor(file)
        cursor.newRow()
            .add(Document.COLUMN_DOCUMENT_ID, documentId)
            .add(Document.COLUMN_DISPLAY_NAME, if (documentId == ROOT_DOCUMENT_ID) ROOT_DOCUMENT_ID else file.name)
            .add(Document.COLUMN_MIME_TYPE, mime)
            .add(Document.COLUMN_SIZE, if (file.isDirectory) null else file.length())
            .add(Document.COLUMN_LAST_MODIFIED, file.lastModified())
            .add(
                Document.COLUMN_FLAGS,
                if (file.isDirectory) {
                    Document.FLAG_DIR_SUPPORTS_CREATE or Document.FLAG_SUPPORTS_DELETE
                } else {
                    Document.FLAG_SUPPORTS_WRITE or Document.FLAG_SUPPORTS_DELETE or Document.FLAG_SUPPORTS_RENAME
                },
            )
    }

    private fun fileFor(documentId: String): File {
        if (documentId == ROOT_DOCUMENT_ID) return rootDir
        if (!documentId.startsWith("$ROOT_DOCUMENT_ID/") || documentId.split('/').any { it == ".." }) {
            throw FileNotFoundException(documentId)
        }
        return File(rootDir, documentId.removePrefix("$ROOT_DOCUMENT_ID/")).also {
            if (!it.exists()) throw FileNotFoundException(documentId)
        }
    }

    private fun idFor(file: File): String {
        val relative = file.relativeTo(rootDir).path
        return if (relative.isEmpty()) ROOT_DOCUMENT_ID else "$ROOT_DOCUMENT_ID/$relative"
    }

    private fun mimeFor(file: File): String =
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "application/octet-stream"

    private companion object {
        const val ROOT_ID = "qa-notes"
        const val ROOT_DOCUMENT_ID = TestMode.QA_FOLDER_NAME
        val DEFAULT_ROOT_PROJECTION = arrayOf(
            Root.COLUMN_ROOT_ID, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_TITLE, Root.COLUMN_FLAGS, Root.COLUMN_ICON,
        )
        val DEFAULT_DOCUMENT_PROJECTION = arrayOf(
            Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS,
        )
    }
}
