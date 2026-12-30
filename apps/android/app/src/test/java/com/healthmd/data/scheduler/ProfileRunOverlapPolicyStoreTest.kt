package com.healthmd.data.scheduler

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import com.google.common.truth.Truth.assertThat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ProfileRunOverlapPolicyStoreTest {
    @get:Rule
    val temporaryFolder = TemporaryFolder()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var store: ProfileRunOverlapPolicyStore

    @Before
    fun setUp() {
        val file = temporaryFolder.newFolder().resolve("overlap.preferences_pb")
        store = ProfileRunOverlapPolicyStore(PreferenceDataStoreFactory.create(scope = scope) { file })
    }

    @After
    fun tearDown() = scope.cancel()

    @Test
    fun `an automation without a choice queues`() = runTest {
        assertThat(store.policy("alpha")).isEqualTo(ProfileRunOverlapPolicy.QUEUE)
    }

    @Test
    fun `a choice belongs to one automation and only non-default choices are kept`() = runTest {
        store.setPolicy("alpha", ProfileRunOverlapPolicy.SKIP)

        assertThat(store.policy("alpha")).isEqualTo(ProfileRunOverlapPolicy.SKIP)
        assertThat(store.policy("beta")).isEqualTo(ProfileRunOverlapPolicy.QUEUE)
        assertThat(store.policies.first()).containsExactly("alpha", ProfileRunOverlapPolicy.SKIP)

        store.setPolicy("alpha", ProfileRunOverlapPolicy.QUEUE)

        assertThat(store.policy("alpha")).isEqualTo(ProfileRunOverlapPolicy.QUEUE)
        assertThat(store.policies.first()).isEmpty()
    }
}
