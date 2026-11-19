package com.healthmd.direct

import android.app.Application
import com.healthmd.BuildConfig
import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.direct.protocol.ArtifactSchema
import com.healthmd.direct.protocol.ProductId
import com.healthmd.direct.protocol.ProtocolLimits
import com.healthmd.direct.protocol.SettingsPolicy
import com.healthmd.direct.protocol.SourceHello
import com.healthmd.direct.protocol.V2Codec
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.RawHealthRepositoryRegistry
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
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
}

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
    val fixedInstallationId = "11111111-2222-4333-8444-555555555555"
    val trust = mockk<DirectCliTrustStore> { every { installationId() } returns fixedInstallationId }
    val settings = mockk<SettingsRepository> {
        coEvery { getConnectedHealthProviderIds() } returns connectedProviders
    }
    ShadowBuild.setModel("Android")
    val coordinator = DirectCliCoordinator(
        trustStore = trust,
        jobStore = mockk(),
        rawProducer = mockk(),
        generatedProducer = mockk(),
        rawRepositories = repositories,
        healthRepository = mockk(),
        settingsRepository = settings,
        entitlementRepository = mockk(),
        distributionPolicy = policy,
        directRawRequestPolicy = mockk(),
        enginePinPlanner = mockk(),
        protocolAuthority = mockk(),
        exportProfileRepository = mockk(),
        snapshotFactory = mockk(),
    )
    val sourceHello = DirectCliCoordinator::class.declaredMemberFunctions.single { it.name == "sourceHello" }
    sourceHello.isAccessible = true
    val hello = sourceHello.callSuspend(coordinator) as SourceHello
    coVerify(exactly = 1) { settings.getConnectedHealthProviderIds() }

    assertEquals(fixedInstallationId, hello.source.installationId)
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
