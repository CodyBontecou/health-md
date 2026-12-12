package com.healthmd.di

import com.healthmd.domain.milestones.AppMilestones
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

/** F-Droid has no analytics: no recorder, state or endpoint is compiled in. */
@Module
@InstallIn(SingletonComponent::class)
object MilestonesModule {
    @Provides
    fun provideAppMilestones(): AppMilestones = AppMilestones.None
}
