package com.healthmd.rawexport

import com.healthmd.direct.DirectRawSnapshotProducer
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Detaches a deterministic synthetic provider from all Android SDK and permission state. */
class DirectRawSourceCaptureTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test
    fun capturesTheSamePartialSourceInBothDirectFormats() = runTest {
        val fixture = TypeScriptDailyShadowTestSupport.root()
            .resolve("packages/healthmd-typescript/tests/fixtures/android-direct-raw-snapshot-v1")
            .toFile()
        val producer = DirectRawSnapshotProducer(
            RawHealthRepositoryRegistry.healthConnectOnly(DirectRawSourceFixture.repository()),
            clock = { DirectRawSourceFixture.created },
        )
        val logicalDigests = mutableSetOf<String>()
        val physicalDigests = mutableSetOf<String>()
        for (format in RawExportFormat.entries) {
            val variant = format.name.lowercase()
            val result = producer.produce(
                jobDirectory = temporary.newFolder(variant),
                providerId = RawHealthRepositoryRegistry.HEALTH_CONNECT,
                request = DirectRawSourceFixture.requestFor(format),
            )
            assertEquals(RawSnapshotStatus.PARTIAL, result.manifest.status)
            assertEquals(1L, result.manifest.recordCount)
            assertEquals(2L, result.manifest.issueCount)
            val artifact = File(result.finalLocation)
            assertEquals(result.bytesWritten, artifact.length())
            assertArrayEquals(File(fixture, "partial.$variant").readBytes(), artifact.readBytes())
            logicalDigests += result.manifest.logicalChecksumSha256
            physicalDigests += result.artifactChecksumSha256
        }
        assertEquals(1, logicalDigests.size)
        assertEquals(2, physicalDigests.size)
    }
}
