package com.healthmd.testing

/**
 * Synthetic changelog for UI tests (`UITEST_CHANGELOG_FIXTURE=media`), the same as Apple's
 * `ChangelogUITestFixture`. The shipped `CHANGELOG.md` has no media in its recent releases, so
 * this exercises every media kind with the release clips debuggable builds bundle. Only the
 * isolated e2e build honors test mode, so release builds never read it.
 */
object ChangelogUITestFixture {
    val MARKDOWN = """
        # Changelog

        ## [Unreleased]

        ### Added
        - Never shown in the app.

        ## [4.0.2] - 2026-11-30

        ### Added
        - Zip every export format into one archive (#101).
          ![Zipping an export](changelog-media/zip-export-files-notelet.mp4 "video collapsed aspect=1:1 duration=0:04")
        - Keep each file type in its own folder.
          ![Folders appearing for each file type](changelog-media/file-type-folders-notelet.mp4 "gif aspect=1:1")

        ### Changed
        - Scheduled exports update only the days that changed.

        ### Fixed
        - Widgets show the latest export again.
          ![Health.md widgets](changelog-media/health-widgets-notelet.png "image collapsed")

        ## [4.0.1] - 2026-11-22

        ### Fixed
        - A plain fix with no media.
    """.trimIndent()
}
