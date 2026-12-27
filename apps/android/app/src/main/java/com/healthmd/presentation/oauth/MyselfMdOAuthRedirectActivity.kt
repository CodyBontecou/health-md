package com.healthmd.presentation.oauth

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import com.healthmd.data.myselfmd.MyselfMdAuthorizationBroker
import com.healthmd.presentation.MainActivity
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

/**
 * Receives `healthmd://myself-md/oauth` from the myself.md sign-in Custom Tab, hands it to the
 * waiting connect sheet and returns to the app, closing the tab above it. Declared in the Play
 * manifest only: F-Droid builds don't offer myself.md. A redirect nobody is waiting for (a stale
 * or foreign link) is dropped; the connector also checks `state` before using a code.
 */
@AndroidEntryPoint
class MyselfMdOAuthRedirectActivity : ComponentActivity() {
    @Inject lateinit var broker: MyselfMdAuthorizationBroker

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val delivered = intent?.data?.let { broker.complete(it.toString()) } == true
        if (delivered) {
            startActivity(
                Intent(this, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
        }
        finish()
    }
}
