package com.healthmd.data.storage

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Protocol feasibility only, before the real foreground application-chain proof. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35],
    shadows = [ForegroundDocumentsResolverShadow::class])
class ForegroundProviderFeasibilityTest {
    @Test fun previewRecognizesAnAbsentParentWithoutOpeningADocument() {
        val controller = ForegroundOwnedDocumentsProvider.create()
        try {
            val provider = controller.get()
            val manager = FileExportManager(ApplicationProvider.getApplicationContext())
            val missing = manager.readPreviewFile(ForegroundOwnedDocumentsProvider.TREE_URI, "health/missing/report.json")
            assertEquals(FileExportManager.PreviewFileRead(null, missing = true), missing)
            assertTrue(provider.events.none { it.startsWith("open:") })
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
        } finally {
            controller.shutdown()
        }
    }

    @Test fun realWriterOverwritesExistingOwnedDocumentThroughResolver() {
        assumeTrue("Explicit synthetic provider characterization only",
            System.getenv("HEALTHMD_CHARACTERIZE_FOREGROUND_LOCAL") == "1")
        repeat(2) {
        val controller = ForegroundOwnedDocumentsProvider.create()
        try {
            val provider = controller.get()
            val id = provider.targetDocumentId()
            val bytes = "{\"synthetic\":true}\n".encodeToByteArray()
            assertTrue(provider.targetBytes().size > bytes.size)
            val manager = FileExportManager(ApplicationProvider.getApplicationContext())
            val wrote = manager.writeFileAtRelativePath(ForegroundOwnedDocumentsProvider.TREE_URI,
                "health/2026-03-15.json", bytes.decodeToString(), FileExportManager.WriteMode.OVERWRITE)
            assertTrue("Owned provider callback trace: ${provider.events}", wrote)
            assertEquals(id, provider.targetDocumentId())
            assertArrayEquals(bytes, provider.targetBytes())
            assertArrayEquals(ForegroundOwnedDocumentsProvider.SENTINEL, provider.sentinelBytes())
            assertEquals(listOf("wt"), provider.outputModes)
            assertEquals(listOf(id), provider.outputDocumentIds)
            assertEquals(bytes.decodeToString(), manager.readFileAtRelativePath(ForegroundOwnedDocumentsProvider.TREE_URI,
                "health/2026-03-15.json"))
        } finally { controller.shutdown() }
        }
    }
}
