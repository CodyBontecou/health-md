package com.healthmd.data.myselfmd

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.google.common.truth.Truth.assertThat
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class MyselfMdConnectionStoreTest {
    private val preferences = ApplicationProvider.getApplicationContext<Context>()
        .getSharedPreferences("myselfmd-store-test-${System.nanoTime()}", Context.MODE_PRIVATE)
    private val store = EncryptedMyselfMdConnectionStore { preferences }

    @Test
    fun `saves one connection per automation and publishes it`() {
        store.save("auto-a", record(), "mup_synthetic_a")
        store.save("auto-b", record(), "mup_synthetic_b")

        assertThat(store.records.value.keys).containsExactly("auto-a", "auto-b")
        assertThat(store.credential("auto-a")).isEqualTo("mup_synthetic_a")
        assertThat(store.credential("auto-b")).isEqualTo("mup_synthetic_b")
    }

    @Test
    fun `signed out is recorded without dropping the connection, and remove forgets both`() {
        store.save("auto-a", record(), "mup_synthetic_a")

        store.update("auto-a") { it.copy(signedOutAtMillis = 5) }
        assertThat(store.records.value.getValue("auto-a").isSignedOut).isTrue()

        store.remove("auto-a")
        assertThat(store.records.value).isEmpty()
        assertThat(store.credential("auto-a")).isNull()
    }

    @Test
    fun `refuses to save anything but an upload credential`() {
        assertThrows(IllegalArgumentException::class.java) { store.save("auto-a", record(), "at_access_token") }
        assertThat(store.records.value).isEmpty()
    }

    @Test
    fun `device id is stable for the install`() {
        val first = store.deviceId()
        assertThat(EncryptedMyselfMdConnectionStore { preferences }.deviceId()).isEqualTo(first)
    }

    private fun record() = MyselfMdConnectionRecord(
        connectionId = "con_synthetic",
        accountLabel = "j•••@example.com",
        connectedAtMillis = 1,
        historyRange = MyselfMdHistoryRange.MONTH,
    )
}
