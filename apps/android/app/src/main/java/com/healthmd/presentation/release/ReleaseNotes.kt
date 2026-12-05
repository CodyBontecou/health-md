package com.healthmd.presentation.release

import android.content.Context
import android.content.res.Resources
import androidx.core.content.pm.PackageInfoCompat
import com.healthmd.BuildConfig
import com.healthmd.testing.ChangelogUITestFixture
import com.healthmd.testing.TestMode

object ReleaseNotesGate {
    fun shouldPresent(
        currentVersionKey: String?,
        lastPresentedVersionKey: String?,
        hasCompletedSetup: Boolean,
        suppressForAutomationOrDebug: Boolean,
    ): Boolean = !currentVersionKey.isNullOrBlank() &&
            hasCompletedSetup &&
            !suppressForAutomationOrDebug &&
            currentVersionKey != lastPresentedVersionKey
}

/**
 * The running build's release-notes identity. The sheet is shown once per [versionKey]
 * (`versionName+versionCode`, persisted as the last presented release version); its content is
 * the bundled `CHANGELOG.md`, read through [AppChangelog].
 */
data class AndroidReleaseNotes(
    /** The version the changelog is read against (`3.5.8`; a UI test may pin another). */
    val versionName: String,
    val versionKey: String,
) {
    companion object {
        fun current(context: Context): AndroidReleaseNotes? {
            val packageInfo = runCatching {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(context.packageName, 0)
            }.getOrNull() ?: return null
            val versionName = packageInfo.versionName ?: return null
            val versionCode = PackageInfoCompat.getLongVersionCode(packageInfo)
            return AndroidReleaseNotes(
                versionName = TestMode.scenario?.releaseNotesCurrentVersion
                    ?: ChangelogVersion.versionName(versionName)
                    ?: versionName,
                versionKey = "$versionName+$versionCode",
            )
        }
    }
}

/** Loads the bundled changelog for the reader's languages (or the UI-test fixture). */
object AppChangelog {
    fun allReleases(context: Context): List<ChangelogRelease> {
        if (TestMode.scenario?.usesChangelogFixture == true) return ChangelogParser.parse(ChangelogUITestFixture.MARKDOWN)
        val locales = Resources.getSystem().configuration.locales
        val languages = (0 until locales.size()).map { locales[it].toLanguageTag() }
        // F-Droid has no paywall: leave out the Play-only purchase and subscription notes.
        return ChangelogLoader.load(context.assets, languages, includePlayOnly = BuildConfig.FLAVOR == "play")
    }

    /** Releases since [lastPresentedVersionKey], up to the running version, newest first. */
    fun whatsNew(
        releases: List<ChangelogRelease>,
        notes: AndroidReleaseNotes,
        lastPresentedVersionKey: String?,
    ): List<ChangelogRelease> = ChangelogVersion.unseen(
        releases,
        lastSeen = ChangelogVersion.versionName(lastPresentedVersionKey),
        current = notes.versionName,
    )

    /** The full history the Settings entry opens: every release up to the running version. */
    fun history(context: Context): List<ChangelogRelease> {
        val current = AndroidReleaseNotes.current(context)?.versionName ?: return allReleases(context)
        return ChangelogVersion.history(allReleases(context), current)
    }
}
