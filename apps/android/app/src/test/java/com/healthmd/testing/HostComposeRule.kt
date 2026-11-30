package com.healthmd.testing

import android.app.Application
import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.core.app.ApplicationProvider
import org.junit.runner.Description
import org.junit.runners.model.Statement
import org.robolectric.Shadows.shadowOf

/**
 * `createComposeRule()` for Robolectric host tests that runs in every build type.
 *
 * `createComposeRule()` launches `androidx.activity.ComponentActivity`, which only the
 * `ui-test-manifest` artifact declares. That artifact is a debug/e2e dependency so test
 * components never reach the release APK, which leaves the release unit-test variant's merged
 * manifest without the activity. This rule registers it with Robolectric's package manager
 * before the activity launches, so the same tests run in `test*DebugUnitTest` and
 * `test*ReleaseUnitTest` without changing what ships.
 */
fun createHostComposeRule(): ComposeContentTestRule {
    val rule = createComposeRule()
    return object : ComposeContentTestRule by rule {
        override fun apply(base: Statement, description: Description): Statement {
            val inner = rule.apply(base, description)
            return object : Statement() {
                override fun evaluate() {
                    val application = ApplicationProvider.getApplicationContext<Application>()
                    shadowOf(application.packageManager).addActivityIfNotPresent(
                        ComponentName(application, ComponentActivity::class.java),
                    )
                    inner.evaluate()
                }
            }
        }
    }
}
