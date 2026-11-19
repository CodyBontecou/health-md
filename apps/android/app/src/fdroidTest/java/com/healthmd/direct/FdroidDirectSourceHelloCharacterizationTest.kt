package com.healthmd.direct

import android.app.Application
import com.healthmd.BuildConfig
import com.healthmd.di.DistributionModule
import com.healthmd.di.HealthDistributionModule
import com.healthmd.domain.distribution.DistributionChannel
import com.healthmd.rawexport.RawHealthRepository
import com.healthmd.rawexport.RawHealthRepositoryRegistry
import io.mockk.mockk
import java.nio.file.Files
import java.nio.file.StandardOpenOption.CREATE_NEW
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class FdroidDirectSourceHelloCharacterizationTest {
    @Test
    fun fdroidSourceHelloOmitsCloudProvidersDespiteConnectedSettings(): Unit = runBlocking {
        val trial = System.getenv("HEALTHMD_CHARACTERIZE_FDROID_SOURCE_HELLO")
        assumeTrue("Synthetic F-Droid owner capture only", trial != null)
        val run = requireNotNull(trial)
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}")))
        assertEquals("fdroid", BuildConfig.DISTRIBUTION_CHANNEL)

        val policy = DistributionModule.provideDistributionPolicy()
        assertEquals(DistributionChannel.FDROID, policy.channel)
        assertFalse(policy.directCloudProvidersAvailable)
        val healthConnect = mockk<RawHealthRepository>()
        val registry = HealthDistributionModule.provideRawHealthRepositoryRegistry(healthConnect)
        assertEquals(setOf(RawHealthRepositoryRegistry.HEALTH_CONNECT), registry.registeredProviderIds())
        assertSame(healthConnect, registry.repositoryFor(RawHealthRepositoryRegistry.HEALTH_CONNECT))
        val staleConnectedProviders = setOf("whoop", "fitbit", "garmin")
        staleConnectedProviders.forEach { assertNull(registry.repositoryFor(it)) }

        val clean = captureDirectSourceHello(policy, registry, connectedProviders = emptySet())
        val stale = captureDirectSourceHello(policy, registry, connectedProviders = staleConnectedProviders)
        assertArrayEquals(clean, stale)

        val runs = sourceHelloEvidenceDirectory().resolve("fdroid-owner-stage/raw-runs")
        Files.createDirectories(runs)
        val evidence = Files.createDirectory(runs.resolve(run))
        Files.write(evidence.resolve("kotlin-source-hello-clean.bin"), clean, CREATE_NEW)
        Files.write(evidence.resolve("kotlin-source-hello-stale.bin"), stale, CREATE_NEW)
        Unit
    }
}
