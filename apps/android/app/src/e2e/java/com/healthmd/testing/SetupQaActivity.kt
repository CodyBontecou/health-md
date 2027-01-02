package com.healthmd.testing

import android.content.Intent
import android.os.Bundle
import android.widget.TextView
import androidx.activity.ComponentActivity
import com.healthmd.presentation.MainActivity

/**
 * E2E-only link that opens first-run setup in a chosen state. Argent can't pass launch extras on
 * Android, so a test clears the app's data and opens `healthmd-qa://setup?uitesting=true&UITEST_...`:
 * every query parameter becomes the launch extra of the same name (see [TestMode]).
 *
 * `uitesting=false` starts real setup, with the device's own Health Connect.
 */
class SetupQaActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (TestMode.isActive) {
            // A scenario lasts as long as its process, so this one would be ignored.
            setContentView(TextView(this).apply { text = "error: clear the app's data first" })
            return
        }
        val data = intent?.data
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                .apply { data?.queryParameterNames?.forEach { putExtra(it, data.getQueryParameter(it)) } },
        )
        finish()
    }
}
