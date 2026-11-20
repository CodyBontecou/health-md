package com.healthmd.di

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.preferencesDataStore
import androidx.work.WorkManager
import com.healthmd.data.drive.GoogleDriveExportOrchestrator
import com.healthmd.data.export.APIEndpointExportRunner
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.AgentDataGatewayExportRunner
import com.healthmd.data.scheduler.AndroidScheduledProfileApiExports
import com.healthmd.data.scheduler.AndroidScheduledProfileDriveExports
import com.healthmd.data.scheduler.AndroidScheduledProfileReceiverCoverage
import com.healthmd.data.scheduler.AndroidScheduledProfileWorkerNotifications
import com.healthmd.data.scheduler.ProfileAlarmDelivery
import com.healthmd.data.scheduler.ScheduledProfileAgentDataExports
import com.healthmd.data.scheduler.ScheduledProfileApiExports
import com.healthmd.data.scheduler.ScheduledProfileDriveExports
import com.healthmd.data.scheduler.ScheduledProfileReceiverCoverage
import com.healthmd.data.scheduler.ScheduledProfileReconciliation
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.scheduler.ScheduledProfileWorkerNotifications
import com.healthmd.domain.repository.EntitlementRepository
import dagger.Lazy
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "health_md_settings")

@Module
@InstallIn(SingletonComponent::class)
object AppModule {

    @Provides
    @Singleton
    fun provideDataStore(@ApplicationContext context: Context): DataStore<Preferences> =
        context.dataStore

    @Provides
    @Singleton
    fun provideWorkManager(@ApplicationContext context: Context): WorkManager =
        WorkManager.getInstance(context)

    @Provides
    fun provideProfileAlarmDelivery(scheduler: Lazy<ScheduledProfileScheduler>): ProfileAlarmDelivery =
        ProfileAlarmDelivery { profileId, generation -> scheduler.get().handleAlarm(profileId, generation) }

    @Provides
    fun provideScheduledProfileAgentDataExports(runner: AgentDataGatewayExportRunner): ScheduledProfileAgentDataExports =
        ScheduledProfileAgentDataExports { dates, settings, onProgress ->
            runner.exportDates(dates = dates, settings = settings, onProgress = onProgress)
        }

    @Provides
    fun provideScheduledProfileApiExports(runner: APIEndpointExportRunner): ScheduledProfileApiExports =
        AndroidScheduledProfileApiExports(runner)

    @Provides
    fun provideScheduledProfileDriveExports(
        @ApplicationContext context: Context,
        orchestrator: GoogleDriveExportOrchestrator,
    ): ScheduledProfileDriveExports = AndroidScheduledProfileDriveExports(context, orchestrator)

    @Provides
    fun provideScheduledProfileReceiverCoverage(
        @ApplicationContext context: Context,
        credentials: APIExportCredentialStore,
        entitlements: EntitlementRepository,
    ): ScheduledProfileReceiverCoverage = AndroidScheduledProfileReceiverCoverage(context, credentials, entitlements)

    @Provides
    fun provideScheduledProfileReconciliation(
        scheduler: Lazy<ScheduledProfileScheduler>,
    ): ScheduledProfileReconciliation = ScheduledProfileReconciliation { scheduler.get().reconcile() }

    @Provides
    fun provideScheduledProfileWorkerNotifications(): ScheduledProfileWorkerNotifications =
        AndroidScheduledProfileWorkerNotifications
}
