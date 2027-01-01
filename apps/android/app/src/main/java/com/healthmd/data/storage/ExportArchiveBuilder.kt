package com.healthmd.data.storage

import com.healthmd.domain.exportengine.isFatalExportEngineFailure
import com.healthmd.domain.exportengine.portableArtifactPathKey
import com.healthmd.domain.exportengine.validateRelativePath
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.CancellationException

/**
 * Builds one run's zip in the app cache, one entry at a time, so a long range never sits in memory.
 * Paths inside are relative to the health subfolder; a file outside it keeps its path from the
 * export folder. Nothing here touches the export folder: a finished file is published separately.
 */
internal class ExportArchiveBuilder(private val directory: File, subfolder: String) {
    /** [mayRepeat]: an entry note covering several days is planned again, with the same bytes, on each of them. */
    class Entry(val relativePath: String, val mayRepeat: Boolean = false, val write: (OutputStream) -> Unit)

    private val subfolderPrefix = subfolder.trim('/').let { if (it.isBlank()) "" else "$it/" }
    /** Portable path key to the SHA-256 of the entry already in the archive. */
    private val written = HashMap<String, String>()
    private var file: File? = null
    private var zip: ZipOutputStream? = null
    private var broken = false

    /** Adds every entry or, when a path is unsafe or taken, none. A failed write spoils the archive. */
    fun add(entries: List<Entry>): Boolean {
        if (broken) return false
        val planned = LinkedHashMap<String, Pair<String, Entry>>()
        for (entry in entries) {
            val path = entry.relativePath.removePrefix(subfolderPrefix)
            try { validateRelativePath(path) } catch (_: IllegalArgumentException) { return false }
            val key = portableArtifactPathKey(path)
            if (key in planned) return false
            val existing = written[key]
            if (existing != null) {
                if (!entry.mayRepeat || existing != sha256(entry)) return false
                continue
            }
            planned[key] = path to entry
        }
        return try {
            val output = openZip()
            for ((key, value) in planned) {
                val (path, entry) = value
                output.putNextEntry(ZipEntry(path))
                val sink = DigestSink(output)
                entry.write(sink)
                output.closeEntry()
                written[key] = sink.sha256()
            }
            true
        } catch (error: Throwable) {
            broken = true
            if (error is CancellationException || error.isFatalExportEngineFailure()) throw error
            false
        }
    }

    /** The complete zip, or null when nothing was added or a write failed. */
    fun finish(): File? {
        val output = zip
        if (broken || output == null || written.isEmpty()) return null
        return try {
            output.close()
            zip = null
            file
        } catch (_: IOException) {
            broken = true
            null
        }
    }

    fun discard() {
        broken = true
        // Closing an entry that failed halfway throws; the file is deleted either way.
        runCatching { zip?.close() }
        zip = null
        file?.let { stale ->
            stale.delete()
            synchronized(activeFiles) { activeFiles -= stale.absolutePath }
        }
        file = null
    }

    private fun openZip(): ZipOutputStream {
        zip?.let { return it }
        if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Archive work folder unavailable")
        val target = File(directory, "${UUID.randomUUID()}.zip")
        synchronized(activeFiles) {
            // Left behind when the app was killed during an earlier run.
            directory.listFiles()?.filterNot { it.absolutePath in activeFiles }?.forEach { it.delete() }
            activeFiles += target.absolutePath
        }
        file = target
        return ZipOutputStream(target.outputStream().buffered()).also { zip = it }
    }

    private fun sha256(entry: Entry): String = DigestSink(null).also(entry.write).sha256()

    /** Hashes what passes through. Closing it leaves the zip open for the next entry. */
    private class DigestSink(private val output: OutputStream?) : OutputStream() {
        private val digest = MessageDigest.getInstance("SHA-256")

        override fun write(value: Int) {
            digest.update(value.toByte())
            output?.write(value)
        }

        override fun write(bytes: ByteArray, offset: Int, length: Int) {
            digest.update(bytes, offset, length)
            output?.write(bytes, offset, length)
        }

        fun sha256(): String = digest.digest().joinToString("") { "%02x".format(it) }
    }

    private companion object {
        val activeFiles = HashSet<String>()
    }
}
