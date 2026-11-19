package com.healthmd.direct

import android.app.Application
import com.healthmd.BuildConfig
import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.direct.protocol.ArtifactSchema
import com.healthmd.direct.protocol.ProductId
import com.healthmd.direct.protocol.ProtocolLimits
import com.healthmd.direct.protocol.SettingsPolicy
import com.healthmd.direct.protocol.SourceHello
import com.healthmd.direct.protocol.SourceStatus
import com.healthmd.direct.protocol.V2Codec
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.RawHealthRepositoryRegistry
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import kotlin.reflect.full.callSuspend
import kotlin.reflect.full.declaredMemberFunctions
import kotlin.reflect.jvm.isAccessible
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowBuild

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class DirectSourceHelloCharacterizationTest {
    @Test
    fun freshAndroidSourceHelloFreezesActualDefaultCapabilityOrder(): Unit = runBlocking {
        val trial = System.getenv("HEALTHMD_CHARACTERIZE_SOURCE_HELLO")
        assumeTrue("Synthetic owner capture only", trial != null)
        val run = requireNotNull(trial)
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}")))
        val bytes = captureDirectSourceHello(
            policy = DistributionPolicy.play(),
            repositories = RawHealthRepositoryRegistry.healthConnectOnly(mockk()),
            connectedProviders = emptySet(),
        )
        val runs = sourceHelloEvidenceDirectory().resolve("raw-runs")
        Files.createDirectories(runs)
        val evidence = Files.createDirectory(runs.resolve(run))
        Files.write(evidence.resolve("kotlin-source-hello.bin"), bytes, CREATE_NEW)
        Unit
    }

    @Test
    fun idleAndroidStatusReportsNativeProtectedDataAndOrderedProducts(): Unit = runBlocking {
        val trial = System.getenv("HEALTHMD_CHARACTERIZE_SOURCE_STATUS")
        assumeTrue("Synthetic owner capture only", trial != null)
        val run = requireNotNull(trial)
        require(run.matches(Regex("[a-z0-9][a-z0-9-]{0,31}")))
        val settings = mockk<SettingsRepository> {
            coEvery { getConnectedHealthProviderIds() } returns emptySet()
        }
        val health = mockk<HealthRepository>()
        val coordinator = directStatusCharacterizationCoordinator(
            DistributionPolicy.play(), RawHealthRepositoryRegistry.healthConnectOnly(mockk()), settings, health,
        )
        val sourceStatus = DirectCliCoordinator::class.declaredMemberFunctions.single { it.name == "sourceStatus" }
        sourceStatus.isAccessible = true
        val runs = sourceHelloEvidenceDirectory().resolveSibling("T11-direct-v2-source-status-next").resolve("raw-runs")
        Files.createDirectories(runs)
        val evidence = Files.createDirectory(runs.resolve(run))
        for ((beforeUnlock, label) in listOf(false to "available", true to "locked")) {
            every { health.isBeforeFirstUnlock() } returns beforeUnlock
            assertEquals(DirectCliConnectionState.Idle, coordinator.state.value)
            val status = sourceStatus.callSuspend(coordinator) as SourceStatus
            assertEquals(FIXED_INSTALLATION_ID, status.source.installationId)
            assertEquals("android", status.source.platform)
            assertEquals("Android", status.source.displayName)
            assertEquals(BuildConfig.VERSION_NAME, status.source.appVersion)
            assertTrue(status.appActive)
            assertEquals(!beforeUnlock, status.protectedDataAvailable)
            assertEquals(false, status.exportInProgress)
            assertEquals(listOf(ProductId.ANDROID_PROVIDER_NATIVE_SNAPSHOT_V1, ProductId.GENERATED_FILES_V1),
                status.availableProducts)
            assertEquals(null, status.activeJobId)
            assertEquals(null, status.message)

            val bytes = V2Codec.encode("status_response", SourceStatus.serializer(), status)
            val envelope = V2Codec.decode(bytes)
            assertEquals("status_response", envelope.type)
            assertEquals(status, V2Codec.decodePayload(envelope, SourceStatus.serializer()))
            Files.write(evidence.resolve("kotlin-status-$label.bin"), bytes, CREATE_NEW)
        }
        verify(exactly = 2) { health.isBeforeFirstUnlock() }
        coVerify(exactly = 2) { settings.getConnectedHealthProviderIds() }
    }
}

private const val FIXED_INSTALLATION_ID = "11111111-2222-4333-8444-555555555555"

internal fun sourceHelloEvidenceDirectory(): Path {
    val root = generateSequence(Path.of("").toAbsolutePath()) { it.parent }.first {
        Files.isRegularFile(it.resolve("packages/contracts/direct-protocol/v2/protocol.md"))
    }
    return root.resolve(".pi/rn-migration/T11-direct-v2-source-hello-next")
}

internal suspend fun captureDirectSourceHello(
    policy: DistributionPolicy,
    repositories: RawHealthRepositoryRegistry,
    connectedProviders: Set<String>,
): ByteArray {
    val settings = mockk<SettingsRepository> {
        coEvery { getConnectedHealthProviderIds() } returns connectedProviders
    }
    val coordinator = directStatusCharacterizationCoordinator(policy, repositories, settings, mockk())
    val sourceHello = DirectCliCoordinator::class.declaredMemberFunctions.single { it.name == "sourceHello" }
    sourceHello.isAccessible = true
    val hello = sourceHello.callSuspend(coordinator) as SourceHello
    coVerify(exactly = 1) { settings.getConnectedHealthProviderIds() }

    assertEquals(FIXED_INSTALLATION_ID, hello.source.installationId)
    assertEquals("android", hello.source.platform)
    assertEquals("Android", hello.source.displayName)
    assertEquals(BuildConfig.VERSION_NAME, hello.source.appVersion)
    assertEquals(ProtocolLimits(262144, 524288, 50331648L), hello.limits)
    val (raw, files) = hello.products
    assertEquals(listOf(ProductId.ANDROID_PROVIDER_NATIVE_SNAPSHOT_V1, ProductId.GENERATED_FILES_V1),
        hello.products.map { it.productId })
    assertEquals(ArtifactSchema("healthmd.raw-snapshot", 1), raw.artifactSchema)
    assertEquals(listOf(ArtifactFormat.JSON, ArtifactFormat.NDJSON), raw.formats)
    assertEquals(listOf("health_connect"), raw.providers)
    assertTrue(raw.settingsPolicies.isEmpty())
    assertEquals(ArtifactSchema("healthmd.generated-files", 1), files.artifactSchema)
    assertEquals(listOf(ArtifactFormat.MARKDOWN, ArtifactFormat.JSON, ArtifactFormat.CSV, ArtifactFormat.OBSIDIAN_BASES),
        files.formats)
    assertTrue(files.providers.isEmpty())
    assertEquals(listOf(SettingsPolicy.SAVED_DEVICE_SETTINGS, SettingsPolicy.PROFILE), files.settingsPolicies)
    assertTrue(hello.products.all { it.supportsResume })

    val bytes = V2Codec.encode("source_hello", SourceHello.serializer(), hello)
    val envelope = V2Codec.decode(bytes)
    assertEquals("source_hello", envelope.type)
    assertEquals(hello, V2Codec.decodePayload(envelope, SourceHello.serializer()))
    return bytes
}

private fun directStatusCharacterizationCoordinator(
    policy: DistributionPolicy,
    repositories: RawHealthRepositoryRegistry,
    settings: SettingsRepository,
    health: HealthRepository,
): DirectCliCoordinator {
    ShadowBuild.setModel("Android")
    return DirectCliCoordinator(
        trustStore = mockk { every { installationId() } returns FIXED_INSTALLATION_ID },
        jobStore = mockk(),
        rawProducer = mockk(),
        generatedProducer = mockk(),
        rawRepositories = repositories,
        healthRepository = health,
        settingsRepository = settings,
        entitlementRepository = mockk(),
        distributionPolicy = policy,
        directRawRequestPolicy = mockk(),
        enginePinPlanner = mockk(),
        protocolAuthority = mockk(),
        exportProfileRepository = mockk(),
        snapshotFactory = mockk(),
    )
}
