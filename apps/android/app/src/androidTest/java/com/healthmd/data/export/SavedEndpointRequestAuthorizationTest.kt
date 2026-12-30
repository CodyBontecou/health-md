package com.healthmd.data.export

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

/** A request carries the token of the saved endpoint an automation is bound to, from the real encrypted store. */
@RunWith(AndroidJUnit4::class)
class SavedEndpointRequestAuthorizationTest {
    private val credentials = EncryptedAPIExportCredentialStore(
        ApplicationProvider.getApplicationContext<android.content.Context>(),
    )
    private val store = SavedAPIEndpointStore(credentials)
    private val created = mutableListOf<String>()

    private suspend fun add(name: String, url: String, token: TokenChange) {
        val result = store.save(null, name, url, token) as SavedAPIEndpointResult.Saved
        created += result.endpoint.id
    }

    @After
    fun cleanUp() = runBlocking { created.forEach { store.delete(it) } }

    @Test
    fun eachSavedEndpointSendsOnlyItsOwnToken() = runBlocking {
        add("Home", "https://home.test.example/health", TokenChange.Set("home-token"))
        add("Lab", "https://lab.test.example/in", TokenChange.Set("lab-token"))
        add("Open", "https://open.test.example/in", TokenChange.Keep)

        assertEquals("Bearer home-token", credentials.requestConfiguration("https://home.test.example/health")?.authorizationHeader)
        assertEquals("Bearer lab-token", credentials.requestConfiguration("https://lab.test.example/in")?.authorizationHeader)
        assertNull(credentials.requestConfiguration("https://open.test.example/in")?.authorizationHeader)
    }
}
