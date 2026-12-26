package com.healthmd.data.billing

import com.healthmd.data.clinicsync.ClinicSyncControlSender
import com.healthmd.data.clinicsync.ClinicSyncExportLauncher
import com.healthmd.data.clinicsync.ClinicSyncPushTransport
import com.healthmd.data.clinicsync.ClinicSyncWakeService
import dagger.BindsOptionalOf
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

/**
 * Synthetic clinic licensing, push, wake service and clinic delivery for Argent QA.
 *
 * Only the `e2e` build type binds one (src/e2e, with its own test-only signing key); every other
 * build, including Play and F-Droid release builds, has no binding, so the optional is always
 * empty there and the reviewed licensing configuration and transports are used. Callers also
 * check `BuildConfig.TEST_MODE_AVAILABLE`, so a stray binding could not activate it either.
 */
interface ClinicSyntheticEnvironment {
    val configuration: ClinicLicensingConfiguration
    val client: ClinicLicensingAPI
    val push: ClinicSyncPushTransport
    val wake: ClinicSyncWakeService
    val sender: ClinicSyncControlSender
    val exporter: ClinicSyncExportLauncher
}

@Module
@InstallIn(SingletonComponent::class)
abstract class ClinicSyntheticEnvironmentModule {
    @BindsOptionalOf
    abstract fun optionalSyntheticEnvironment(): ClinicSyntheticEnvironment
}

internal fun java.util.Optional<ClinicSyntheticEnvironment>.inTestBuild(): ClinicSyntheticEnvironment? =
    orElse(null)?.takeIf { com.healthmd.BuildConfig.TEST_MODE_AVAILABLE }
