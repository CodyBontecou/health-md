package com.healthmd.di

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.preferencesDataStore
import androidx.work.WorkManager
import com.healthmd.data.scheduler.AndroidScheduledProfileWorkerNotifications
import com.healthmd.data.scheduler.ProfileAlarmDelivery
import com.healthmd.data.scheduler.ScheduledProfileReconciliation
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.scheduler.ScheduledProfileWorkerNotifications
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
    fun provideScheduledProfileReconciliation(
        scheduler: Lazy<ScheduledProfileScheduler>,
    ): ScheduledProfileReconciliation = ScheduledProfileReconciliation { scheduler.get().reconcile() }

    @Provides
    fun provideScheduledProfileWorkerNotifications(): ScheduledProfileWorkerNotifications =
        AndroidScheduledProfileWorkerNotifications
}
