package com.healthmd.di

import com.healthmd.data.myselfmd.EncryptedMyselfMdConnectionStore
import com.healthmd.data.myselfmd.MyselfMdApiClient
import com.healthmd.data.myselfmd.MyselfMdConnectionStore
import com.healthmd.data.myselfmd.MyselfMdFirstRecordSource
import com.healthmd.data.myselfmd.MyselfMdOAuthClient
import com.healthmd.domain.repository.HealthRepository
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton
import okhttp3.OkHttpClient

/** myself.md Cloud: connection API, sign-in and the per-automation connection store. */
@Module
@InstallIn(SingletonComponent::class)
abstract class MyselfMdModule {
    @Binds
    @Singleton
    abstract fun bindConnectionStore(store: EncryptedMyselfMdConnectionStore): MyselfMdConnectionStore

    companion object {
        // Shares the app's connection pool, but never follows redirects: a bearer credential must
        // not travel to another host.
        @Provides
        @Singleton
        fun provideMyselfMdApiClient(client: OkHttpClient): MyselfMdApiClient =
            MyselfMdApiClient(MyselfMdApiClient.defaultHttpClient(client))

        // In UI test mode the health repository answers from the synthetic fixtures.
        @Provides
        @Singleton
        fun provideMyselfMdFirstRecordSource(health: HealthRepository): MyselfMdFirstRecordSource =
            MyselfMdFirstRecordSource { health.getEarliestDataDate() }

        @Provides
        @Singleton
        fun provideMyselfMdOAuthClient(client: OkHttpClient): MyselfMdOAuthClient =
            MyselfMdOAuthClient(MyselfMdApiClient.defaultHttpClient(client))
    }
}
