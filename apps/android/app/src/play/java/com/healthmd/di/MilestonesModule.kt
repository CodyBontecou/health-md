package com.healthmd.di

import android.content.Context
import android.provider.Settings
import com.healthmd.BuildConfig
import com.healthmd.domain.milestones.AppMilestones
import com.healthmd.milestones.HttpMilestoneTransport
import com.healthmd.milestones.HttpRegionSource
import com.healthmd.milestones.LoggingMilestoneTransport
import com.healthmd.milestones.MilestoneTestOverrides
import com.healthmd.milestones.PlayAppMilestones
import com.healthmd.milestones.RegionRule
import com.healthmd.milestones.SharedPreferencesMilestoneStore
import com.healthmd.milestones.TEST_LAB_SETTING
import com.healthmd.milestones.isTestLabDevice
import com.healthmd.testing.TestMode
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import java.util.concurrent.TimeUnit
import javax.inject.Singleton
import okhttp3.OkHttpClient

/** Google Play: anonymous onboarding milestones (`docs/analytics/app-milestones.md`). */
@Module
@InstallIn(SingletonComponent::class)
object MilestonesModule {
    @Provides
    @Singleton
    fun providePlayAppMilestones(@ApplicationContext context: Context, client: OkHttpClient): PlayAppMilestones {
        // The app's shared client (connection pool), with short timeouts and no redirects.
        val milestoneClient = client.newBuilder()
            .callTimeout(15, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build()
        val production = HttpMilestoneTransport(milestoneClient)
        val logging = LoggingMilestoneTransport()
        val onTestLab = isTestLabDevice(Settings.System.getString(context.contentResolver, TEST_LAB_SETTING))
        return PlayAppMilestones(
            store = SharedPreferencesMilestoneStore(context),
            region = HttpRegionSource(milestoneClient),
            // Debug, e2e and test-mode builds never send to production, nor do Google's test devices.
            transport = { if (BuildConfig.DEBUG || TestMode.isActive || onTestLab) logging else production },
            versionName = BuildConfig.VERSION_NAME,
            testOverrides = {
                TestMode.scenario?.let { MilestoneTestOverrides(RegionRule.fromWire(it.milestonesRegion), it.resetsMilestones) }
            },
        )
    }

    @Provides
    fun provideAppMilestones(recorder: PlayAppMilestones): AppMilestones = recorder
}
