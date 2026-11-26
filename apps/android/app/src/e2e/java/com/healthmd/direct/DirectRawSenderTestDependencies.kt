package com.healthmd.direct

import com.healthmd.data.scheduler.ScheduledProfileSnapshotFactory
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.exportengine.ExportEnginePinPlanner
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.HealthRepository
import com.healthmd.domain.repository.SettingsRepository
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

/** Available only in the isolated E2E app. */
@EntryPoint
@InstallIn(SingletonComponent::class)
interface DirectRawSenderTestDependencies {
    fun trustStore(): DirectCliTrustStore
    fun jobStore(): DirectCliJobStore
    fun generatedProducer(): DirectGeneratedFilesProducer
    fun healthRepository(): HealthRepository
    fun settingsRepository(): SettingsRepository
    fun entitlementRepository(): EntitlementRepository
    fun distributionPolicy(): DistributionPolicy
    fun rawRequestPolicy(): DistributionDirectRawRequestPolicy
    fun enginePinPlanner(): ExportEnginePinPlanner
    fun protocolAuthority(): AndroidDirectProtocolAuthority
    fun exportProfileRepository(): ExportProfileRepository
    fun snapshotFactory(): ScheduledProfileSnapshotFactory
}
