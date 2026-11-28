package com.healthmd.data.storage

import android.content.pm.ProviderInfo
import android.content.Context
import android.content.ContentResolver
import androidx.test.core.app.ApplicationProvider
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsProvider
import com.healthmd.domain.model.FolderOrganization
import java.io.File
import java.io.FileNotFoundException
import java.nio.file.Files
import java.time.LocalDate
import org.robolectric.Robolectric
import org.robolectric.android.controller.ContentProviderController
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowContentResolver

/** Test-only closed authority over fixed synthetic paths. */
class ForegroundOwnedDocumentsProvider : DocumentsProvider() {
    enum class Destination { NEW_FOLDER, MIXED, UNREADABLE, LOADING }

    private val directory = Files.createTempDirectory("healthmd-foreground-owned-documents-").toFile()
    private val target = File(directory, "target.bin")
    private val sentinel = File(directory, "sentinel.bin")
    private val outputs = linkedMapOf(
        TARGET_ID to Output("2026-03-15.json", "application/json", target),
    )
    private var seeded = false
    private var destination: Destination? = null
    private var healthFolderExists = true
    private val permittedCreations = mutableMapOf<String, Output>()
    private var editScopedNoteDuringAggregate = false
    private var isoWeek = false
    private var folderOrganization = FolderOrganization.FLAT
    private val hasYearFolder: Boolean
        get() = isoWeek || folderOrganization == FolderOrganization.BY_YEAR ||
            folderOrganization == FolderOrganization.BY_YEAR_MONTH
    private val hasLeafFolder: Boolean
        get() = isoWeek || folderOrganization == FolderOrganization.BY_MONTH ||
            folderOrganization == FolderOrganization.BY_YEAR_MONTH
    private val leafFolderName: String
        get() = if (isoWeek) "Week 11" else "03"
    private val outputFolderPath: String
        get() = listOfNotNull("health", "2026".takeIf { hasYearFolder }, leafFolderName.takeIf { hasLeafFolder })
            .joinToString("/")

    private fun isNestedFolder(id: String): Boolean =
        (hasYearFolder && id == ISO_YEAR_ID) || (hasLeafFolder && id == ISO_WEEK_ID)
    val events = mutableListOf<String>()
    val outputModes = mutableListOf<String>()
    val outputDocumentIds = mutableListOf<String>()
    val outputAttempts = mutableListOf<String>()
    private var refusedOutputId: String? = null

    override fun onCreate(): Boolean = true

    fun seed(
        fourFormats: Boolean = false,
        secondDay: Boolean = false,
        isoWeek: Boolean = false,
        march8: Boolean = false,
        journalNames: Boolean = false,
        journalPairDate: String? = null,
        julyThreeDayPair: Boolean = false,
        scopedNote: ByteArray? = null,
        editScopedNoteDuringAggregate: Boolean = false,
        folderOrganization: FolderOrganization = FolderOrganization.FLAT,
        journalAlternateFourFormats: Boolean = false,
        fourFormatDate: LocalDate? = null,
    ) {
        check(!seeded)
        require(!editScopedNoteDuringAggregate || scopedNote != null)
        require(scopedNote == null || (!fourFormats && !secondDay && !isoWeek && !march8 &&
            !journalNames && journalPairDate == null && !julyThreeDayPair))
        this.editScopedNoteDuringAggregate = editScopedNoteDuringAggregate
        require(!julyThreeDayPair || (!fourFormats && !secondDay && !isoWeek && !march8 && !journalNames &&
            journalPairDate == null))
        require(!secondDay || fourFormats)
        require(!isoWeek || (fourFormats && !secondDay))
        require(folderOrganization == FolderOrganization.FLAT ||
            (fourFormats && !isoWeek && !secondDay && !march8 && !journalNames &&
            journalPairDate == null && !julyThreeDayPair && scopedNote == null))
        require(!march8 || (fourFormats && !secondDay && !isoWeek))
        require(!journalNames || (fourFormats && !secondDay && !isoWeek && !march8))
        if (journalPairDate != null) {
            require(fourFormats && !journalNames && !isoWeek)
            require((march8 && journalPairDate == "2026-03-08") ||
                (secondDay && journalPairDate == "2026-03-16"))
        }
        this.isoWeek = isoWeek
        this.folderOrganization = folderOrganization
        require(fourFormatDate == null || (fourFormats && !march8))
        val day = fourFormatDate?.toString() ?: if (march8) "2026-03-08" else "2026-03-15"
        if (march8 || fourFormatDate != null) outputs[TARGET_ID] = Output("$day.json", "application/json", target)
        if (fourFormats) {
            outputs[MARKDOWN_ID] = Output("$day.md", "text/markdown", File(directory, "markdown.bin"))
            outputs[BASES_ID] = Output("$day-bases.md", "text/markdown", File(directory, "bases.bin"))
            outputs[CSV_ID] = Output("$day.csv", "text/csv", File(directory, "csv.bin"))
        }
        if (secondDay) {
            outputs["owned-next-markdown"] = Output("2026-03-16.md", "text/markdown", File(directory, "next-markdown.bin"))
            outputs["owned-next-bases"] = Output("2026-03-16-bases.md", "text/markdown", File(directory, "next-bases.bin"))
            outputs["owned-next-json"] = Output("2026-03-16.json", "application/json", File(directory, "next-json.bin"))
            outputs["owned-next-csv"] = Output("2026-03-16.csv", "text/csv", File(directory, "next-csv.bin"))
        }
        if (journalNames) {
            outputs["owned-journal-markdown"] = Output("journal-2026-03-15.md", "text/markdown", File(directory, "journal-markdown.bin"))
            outputs["owned-journal-bases"] = Output("journal-2026-03-15-bases.md", "text/markdown", File(directory, "journal-bases.bin"))
            outputs["owned-journal-json"] = Output("journal-2026-03-15.json", "application/json", File(directory, "journal-json.bin"))
            outputs["owned-journal-csv"] = Output("journal-2026-03-15.csv", "text/csv", File(directory, "journal-csv.bin"))
        }
        if (journalPairDate != null) {
            outputs["owned-journal-$journalPairDate-markdown"] = Output(
                "journal-$journalPairDate.md", "text/markdown", File(directory, "journal-pair-markdown.bin"))
            outputs["owned-journal-$journalPairDate-json"] = Output(
                "journal-$journalPairDate.json", "application/json", File(directory, "journal-pair-json.bin"))
        }
        if (journalAlternateFourFormats) {
            require(journalPairDate == "2026-03-16" && secondDay)
            outputs["owned-journal-2026-03-16-bases"] = Output(
                "journal-2026-03-16-bases.md", "text/markdown", File(directory, "journal-alternate-bases.bin"))
            outputs["owned-journal-2026-03-16-csv"] = Output(
                "journal-2026-03-16.csv", "text/csv", File(directory, "journal-alternate-csv.bin"))
        }
        if (julyThreeDayPair) {
            outputs.clear()
            for (date in listOf("2026-07-27", "2026-07-28", "2026-07-29")) {
                outputs["owned-$date-markdown"] = Output("$date.md", "text/markdown", File(directory, "$date.md"))
                outputs["owned-$date-json"] = Output("$date.json", "application/json", File(directory, "$date.json"))
            }
        }
        outputs.values.forEach { it.file.writeBytes(OLD_TARGET) }
        if (scopedNote != null) {
            val note = File(directory, "scoped-night-note.md")
            note.writeBytes(scopedNote)
            outputs[SCOPED_NOTE_ID] = Output("2026-03-15.md", "text/markdown", note)
        }
        sentinel.writeBytes(SENTINEL)
        seeded = true
    }

    fun targetBytes(): ByteArray = target.readBytes()
    fun sentinelBytes(): ByteArray = sentinel.readBytes()
    fun targetDocumentId(): String = TARGET_ID

    fun replaceAggregateBaseline(content: String) {
        check(seeded && destination == null && outputs.size == 4)
        for (output in outputs.values) output.file.writeText(content)
    }

    fun configureDestination(shape: Destination) {
        check(seeded && destination == null && outputs.size == 4 && outputFolderPath == "health")
        destination = shape
        when (shape) {
            Destination.NEW_FOLDER -> {
                healthFolderExists = false
                permittedCreations.putAll(outputs)
            }
            Destination.MIXED -> {
                outputs.getValue(MARKDOWN_ID).file.writeBytes(byteArrayOf())
                permittedCreations[CSV_ID] = outputs.getValue(CSV_ID)
            }
            Destination.UNREADABLE -> Unit
            Destination.LOADING -> permittedCreations[TARGET_ID] = outputs.getValue(TARGET_ID)
        }
        for ((id, output) in permittedCreations) {
            check(output.file.delete())
            outputs.remove(id)
        }
    }

    fun outputIdsByPath(): Map<String, String> = outputs.entries.associate { (id, output) ->
        outputPath(id, output) to id
    }

    fun outputBytesByPath(): Map<String, ByteArray> = outputs.entries.associate { (id, output) ->
        outputPath(id, output) to output.file.readBytes()
    }

    fun seedExistingOutputBytes(bytesByPath: Map<String, ByteArray>) {
        check(seeded && destination == null && outputAttempts.isEmpty())
        check(bytesByPath.keys == outputIdsByPath().keys)
        for ((id, output) in outputs) {
            output.file.writeBytes(bytesByPath.getValue(outputPath(id, output)))
        }
    }

    fun refuseWritesAt(path: String) {
        refusedOutputId = outputIdsByPath().getValue(path)
    }

    private fun outputPath(id: String, output: Output): String =
        "${if (id == SCOPED_NOTE_ID) "Daily" else outputFolderPath}/${output.name}"

    override fun queryRoots(projection: Array<out String>?): Cursor {
        val columns = projection ?: arrayOf(DocumentsContract.Root.COLUMN_ROOT_ID,
            DocumentsContract.Root.COLUMN_DOCUMENT_ID, DocumentsContract.Root.COLUMN_TITLE,
            DocumentsContract.Root.COLUMN_FLAGS)
        return MatrixCursor(columns).apply { addRow(columns.map<String, Any?> { column -> when (column) {
            DocumentsContract.Root.COLUMN_ROOT_ID -> ROOT_ID
            DocumentsContract.Root.COLUMN_DOCUMENT_ID -> ROOT_ID
            DocumentsContract.Root.COLUMN_TITLE -> "Synthetic foreground tree"
            DocumentsContract.Root.COLUMN_FLAGS -> 0
            else -> null
        } }.toTypedArray()) }
    }

    override fun queryDocument(documentId: String, projection: Array<out String>?): Cursor {
        requireKnown(documentId)
        events += "query-document:$documentId"
        return documents(listOf(documentId), projection)
    }

    override fun queryChildDocuments(parentDocumentId: String, projection: Array<out String>?, sortOrder: String?): Cursor {
        requireKnown(parentDocumentId)
        val ids = when (parentDocumentId) {
            ROOT_ID -> if (SCOPED_NOTE_ID in outputs) listOf(HEALTH_ID, SENTINEL_ID, DAILY_ID)
                else listOf(HEALTH_ID, SENTINEL_ID).filter { it != HEALTH_ID || healthFolderExists }
            HEALTH_ID -> when {
                hasYearFolder -> listOf(ISO_YEAR_ID)
                hasLeafFolder -> listOf(ISO_WEEK_ID)
                else -> outputs.keys.filter { it != SCOPED_NOTE_ID }
            }
            DAILY_ID -> listOf(SCOPED_NOTE_ID)
            ISO_YEAR_ID -> if (hasLeafFolder) listOf(ISO_WEEK_ID) else outputs.keys.toList()
            ISO_WEEK_ID -> outputs.keys.toList()
            else -> throw FileNotFoundException("Synthetic folder unavailable")
        }
        events += "query-children:$parentDocumentId"
        return documents(ids, projection).also {
            if (parentDocumentId == HEALTH_ID && destination == Destination.LOADING) {
                it.extras = Bundle().apply { putBoolean(DocumentsContract.EXTRA_LOADING, true) }
            }
        }
    }

    override fun isChildDocument(parentDocumentId: String, documentId: String): Boolean = when (parentDocumentId) {
        ROOT_ID -> documentId == HEALTH_ID || documentId == SENTINEL_ID || documentId in outputs ||
            (documentId == DAILY_ID && SCOPED_NOTE_ID in outputs) ||
            isNestedFolder(documentId)
        HEALTH_ID -> (documentId in outputs && documentId != SCOPED_NOTE_ID) ||
            isNestedFolder(documentId)
        DAILY_ID -> documentId == SCOPED_NOTE_ID && documentId in outputs
        ISO_YEAR_ID -> hasYearFolder && ((hasLeafFolder && documentId == ISO_WEEK_ID) || documentId in outputs)
        ISO_WEEK_ID -> hasLeafFolder && documentId in outputs
        else -> false
    }

    override fun openDocument(documentId: String, mode: String, signal: CancellationSignal?): ParcelFileDescriptor {
        check(seeded)
        if (destination == Destination.UNREADABLE && documentId == TARGET_ID && mode == "r") {
            events += "unreadable:$documentId"
            throw FileNotFoundException("Synthetic read unavailable")
        }
        val file = if (documentId == SENTINEL_ID) {
            sentinel
        } else {
            outputs[documentId]?.file ?: throw FileNotFoundException("Synthetic document unavailable")
        }
        val flags = when {
            mode == "r" -> ParcelFileDescriptor.MODE_READ_ONLY
            mode == "wt" && documentId in outputs -> {
                outputAttempts += documentId
                if (documentId == refusedOutputId) throw FileNotFoundException("Synthetic write unavailable")
                outputModes += mode
                outputDocumentIds += documentId
                ParcelFileDescriptor.MODE_WRITE_ONLY or ParcelFileDescriptor.MODE_TRUNCATE
            }
            else -> throw FileNotFoundException("Synthetic document mode unavailable")
        }
        events += "open:$documentId:$mode"
        if (editScopedNoteDuringAggregate && documentId == TARGET_ID && mode == "wt") {
            outputs.getValue(SCOPED_NOTE_ID).file.writeBytes(CONCURRENT_SCOPED_NOTE)
            events += "external-edit:$SCOPED_NOTE_ID"
        }
        return ParcelFileDescriptor.open(file, flags)
    }

    override fun createDocument(parentDocumentId: String, mimeType: String, displayName: String): String {
        if (!healthFolderExists && parentDocumentId == ROOT_ID && displayName == "health" &&
            mimeType == DocumentsContract.Document.MIME_TYPE_DIR) {
            healthFolderExists = true
            events += "create:$HEALTH_ID"
            return HEALTH_ID
        }
        val permitted = permittedCreations.entries.singleOrNull { (_, output) ->
            output.name == displayName && output.mimeType == mimeType
        } ?: throw FileNotFoundException("Synthetic creation is outside this scope")
        check(healthFolderExists && parentDocumentId == HEALTH_ID && permitted.value.file.createNewFile())
        val id = "new-${permitted.key}"
        outputs[id] = permitted.value
        permittedCreations.remove(permitted.key)
        events += "create:$id"
        return id
    }

    override fun deleteDocument(documentId: String) {
        throw FileNotFoundException("Synthetic deletion is outside this scope")
    }

    override fun shutdown() {
        check(directory.deleteRecursively()) { "Synthetic provider cleanup failed" }
        super.shutdown()
    }

    private fun requireKnown(id: String) {
        if (id !in outputs && id !in setOf(ROOT_ID, HEALTH_ID, SENTINEL_ID) &&
            !(id == DAILY_ID && SCOPED_NOTE_ID in outputs) &&
            !isNestedFolder(id)) {
            throw FileNotFoundException("Synthetic document unavailable")
        }
    }

    private fun documents(ids: List<String>, projection: Array<out String>?): Cursor {
        val columns = projection ?: arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_FLAGS, DocumentsContract.Document.COLUMN_SIZE)
        return MatrixCursor(columns).apply {
            for (id in ids) addRow(columns.map<String, Any?> { column -> when (column) {
                DocumentsContract.Document.COLUMN_DOCUMENT_ID -> id
                DocumentsContract.Document.COLUMN_DISPLAY_NAME -> when (id) {
                    ROOT_ID -> "Synthetic root"
                    HEALTH_ID -> "health"
                    DAILY_ID -> "Daily"
                    ISO_YEAR_ID -> "2026"
                    ISO_WEEK_ID -> leafFolderName
                    else -> outputs[id]?.name ?: "unrelated.txt"
                }
                DocumentsContract.Document.COLUMN_MIME_TYPE -> when (id) {
                    ROOT_ID, HEALTH_ID, DAILY_ID, ISO_YEAR_ID, ISO_WEEK_ID -> DocumentsContract.Document.MIME_TYPE_DIR
                    else -> outputs[id]?.mimeType ?: "text/plain"
                }
                DocumentsContract.Document.COLUMN_FLAGS -> if (id in outputs) DocumentsContract.Document.FLAG_SUPPORTS_WRITE else 0
                DocumentsContract.Document.COLUMN_SIZE -> when (id) {
                    SENTINEL_ID -> sentinel.length()
                    else -> outputs[id]?.file?.length() ?: 0L
                }
                DocumentsContract.Document.COLUMN_LAST_MODIFIED -> 0L
                else -> null
            } }.toTypedArray())
        }
    }

    private data class Output(val name: String, val mimeType: String, val file: File)

    companion object {
        const val AUTHORITY = "com.healthmd.migration.foreground.documents"
        const val ROOT_ID = "owned-root"
        const val HEALTH_ID = "owned-health-directory"
        const val ISO_YEAR_ID = "owned-iso-year-directory"
        const val ISO_WEEK_ID = "owned-iso-week-directory"
        const val TARGET_ID = "owned-target-json"
        private const val DAILY_ID = "owned-daily-note-directory"
        private const val SCOPED_NOTE_ID = "owned-scoped-night-note"
        val CONCURRENT_SCOPED_NOTE: ByteArray
            get() = "Edited by the synthetic user between planning and commit.\n".encodeToByteArray()
        private const val MARKDOWN_ID = "owned-target-markdown"
        private const val BASES_ID = "owned-target-bases"
        private const val CSV_ID = "owned-target-csv"
        const val SENTINEL_ID = "owned-unrelated-document"
        const val TREE_URI = "content://$AUTHORITY/tree/$ROOT_ID"
        val OLD_TARGET: ByteArray get() = ("old-synthetic-body-".repeat(256) + "\n").encodeToByteArray()
        val SENTINEL: ByteArray get() = "unrelated synthetic document must stay unchanged\n".encodeToByteArray()

        fun create(
            fourFormats: Boolean = false,
            secondDay: Boolean = false,
            isoWeek: Boolean = false,
            march8: Boolean = false,
            journalNames: Boolean = false,
            journalPairDate: String? = null,
            julyThreeDayPair: Boolean = false,
            scopedNote: ByteArray? = null,
            editScopedNoteDuringAggregate: Boolean = false,
            folderOrganization: FolderOrganization = FolderOrganization.FLAT,
            journalAlternateFourFormats: Boolean = false,
            fourFormatDate: LocalDate? = null,
        ): ContentProviderController<ForegroundOwnedDocumentsProvider> =
            Robolectric.buildContentProvider(ForegroundOwnedDocumentsProvider::class.java).create(ProviderInfo().apply {
                val app = ApplicationProvider.getApplicationContext<Context>()
                packageName = app.packageName
                applicationInfo = app.applicationInfo
                authority = AUTHORITY
                name = ForegroundOwnedDocumentsProvider::class.java.name
                exported = true
                grantUriPermissions = true
                readPermission = "android.permission.MANAGE_DOCUMENTS"
                writePermission = "android.permission.MANAGE_DOCUMENTS"
            }).also {
                it.get().seed(fourFormats, secondDay, isoWeek, march8, journalNames, journalPairDate,
                    julyThreeDayPair, scopedNote, editScopedNoteDuringAggregate, folderOrganization,
                    journalAlternateFourFormats, fourFormatDate)
            }
    }
}

/** Model Android's Binder query-argument translation for the owned provider in JVM tests. */
@Implements(ContentResolver::class)
class ForegroundDocumentsResolverShadow : ShadowContentResolver() {
    @Implementation
    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? {
        if (uri.authority != ForegroundOwnedDocumentsProvider.AUTHORITY) {
            return super.query(uri, projection, selection, selectionArgs, sortOrder)
        }
        check(selection == null && selectionArgs == null && sortOrder == null)
        return super.query(uri, projection, Bundle.EMPTY, null)
    }
}
