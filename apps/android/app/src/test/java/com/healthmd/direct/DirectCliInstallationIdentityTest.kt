package com.healthmd.direct

import android.content.Context
import io.mockk.every
import io.mockk.mockk
import java.io.File
import java.util.UUID
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DirectCliInstallationIdentityTest {
    @get:Rule val storage = TemporaryFolder()

    @Test
    fun historicalInstallationIdentitySurvivesTwoReconstructedOwners() {
        val noBackup = storage.newFolder("retained-no-backup")
        val identity = seedRetainedIdentity(noBackup)

        repeat(2) {
            val reconstructed = store(noBackup)
            assertEquals(identity.parentFile, reconstructed.rootDirectory())
            assertEquals(RETAINED_ID, reconstructed.installationId())
            assertArrayEquals(retainedBytes, identity.readBytes())
            assertEquals(listOf("installation-id"), identity.parentFile.list()?.toList())
        }
    }

    @Test
    fun freshInstallationPersistsItsOwnIdentityAlongsideAnExistingStore() {
        val sibling = seedRetainedIdentity(storage.newFolder("sibling-no-backup"))
        val missingNoBackup = File(storage.root, "fresh-no-backup")
        assertFalse(missingNoBackup.exists())

        val fresh = store(missingNoBackup)
        val identity = File(fresh.rootDirectory(), "installation-id")
        assertFalse(identity.exists())
        val newId = fresh.installationId()
        assertNotEquals(RETAINED_ID, newId)
        val parsed = UUID.fromString(newId)
        assertEquals(4, parsed.version())
        assertEquals(2, parsed.variant())
        assertEquals(parsed.toString(), newId)
        assertEquals(File(missingNoBackup, "direct-cli"), identity.parentFile)
        assertArrayEquals(newId.toByteArray(Charsets.US_ASCII), identity.readBytes())

        assertEquals(newId, store(missingNoBackup).installationId())
        assertArrayEquals(newId.toByteArray(Charsets.US_ASCII), identity.readBytes())
        assertArrayEquals(retainedBytes, sibling.readBytes())
        assertTrue(sibling.isFile)
        assertEquals(listOf("installation-id"), sibling.parentFile.list()?.toList())
        assertEquals(listOf("installation-id"), identity.parentFile.list()?.toList())
    }

    private fun store(noBackup: File): DirectCliTrustStore =
        DirectCliTrustStore(mockk<Context> { every { noBackupFilesDir } returns noBackup })

    private fun seedRetainedIdentity(noBackup: File): File {
        val root = File(noBackup, "direct-cli")
        check(root.mkdir())
        return File(root, "installation-id").apply { writeBytes(retainedBytes) }
    }

    private val retainedBytes: ByteArray get() = RETAINED_ID.toByteArray(Charsets.US_ASCII)

    private companion object {
        // A synthetic canonical UUID v4 in android/v1.5.3's raw, newline-free ASCII format.
        const val RETAINED_ID = "f52e94ea-63fc-4fa8-8de5-7d3299da31f2"
    }
}
