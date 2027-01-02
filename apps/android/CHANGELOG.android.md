# Changelog

Changes to the Health.md Android app, by its own version (`versionName`). The app shows these
entries in What's new; the iPhone, iPad, Mac and Watch apps keep `apps/apple/CHANGELOG.md`.
Each entry comes from that version's Google Play release notes
(`app/src/main/play/release-notes/en-US/default.txt`).
An entry ending in `<!-- play -->` is Google Play only (purchases, subscriptions, the paywall):
the F-Droid build has no paywall, so its What's new leaves those entries out.
Notes for the next release go straight under `## [X.Y.Z]` (date optional, no `[Unreleased]`
section): the app hides entries newer than its own version. CI requires an entry for the current
`versionName` with at least one note that is not Play only (`scripts/ci/check_changelog_versions.py`).

## [3.5.12]

### Added
- Write the date property your way: choose Custom pattern under Format and build it from placeholders, like {day}-{month}-{year}.
- Add a data dictionary: a file beside your exports that explains every field and its unit. It is on for new installs; if you already use the app, turn on Write data dictionary under Formats.
- Only update days that changed: an automation can now skip the look-back days whose Health Connect data hasn't changed since its last run. It is on for new automations; for the ones you already have, turn it on under Schedule. The same page shows what the last run did and has Re-export everything. Automations that write a range summary still export every day.
- Package an export as one zip file: turn on Zip export files under Formats. Daily notes are still updated in place.
- Write a range summary: one file with totals, averages and coverage for the dates you export. Turn on Range summaries under Formats, or choose Range summary only in Export now to skip the daily files.

### Changed
- New workout notes from Individual Entry Tracking now say `type: workout` instead of `type: workouts`. Notes you already have keep `workouts` unless you export those days again, so if you query `workouts` in Obsidian, update the query to match both.

## [3.5.11]

### Changed
- The notes saved during setup no longer use up your free export, so you still have one afterwards. <!-- play -->
- When Health Connect has no data yet, setup now explains how to connect your watch or health app and lets you check again.
- Choosing a folder during setup now opens in Documents instead of a location Android doesn't allow.

### Fixed
- Days with no health data no longer produce notes containing only an estimated calorie total.

## [3.5.10] - 2026-12-23

### Added
- Subscribers can now switch to Lifetime right from the Subscription screen. <!-- play -->
- Use {YR} in file names and folders to add a two-digit year, like 26.
- Health.md is now available in Italian and Korean.

### Changed
- The Subscription screen now shows "Renews" or "Ends" with the date, depending on whether auto-renew is on. <!-- play -->
- Translations in every language were reviewed for clearer, more consistent wording, including Google Drive screens.

### Fixed
- Old pricing text, like "5 free exports", no longer appears on the paywall in some languages. <!-- play -->

## [3.5.9] - 2026-12-10

### Added
- On the last setup step, "Make it daily?", you can now buy Lifetime outright instead of starting the trial. <!-- play -->

### Fixed
- Choosing "Choose fields…" for a metric no longer loses the fields you picked when you save.
- If you've had a Health.md subscription before, "Make it daily?" now offers the yearly plan and Lifetime instead of waiting on a free trial that Google Play won't give you. <!-- play -->

## [3.5.8] - 2026-11-30

### Added
- The note composer shows where each metric goes, with a property or text-only choice.
- Date properties gain an EU dash format.

### Changed
- Your profile decides which metrics go into each note.
- Refreshed Spanish translation.

### Fixed
- Fixes for crashes, out-of-memory errors and freezes in large exports, folder writes and widgets.

## [3.5.7] - 2026-11-21

### Added
- An automation's Schedule page shows exact-timing, background and notification warnings.
- Restore Purchase is available during setup. <!-- play -->

### Changed
- Health Connect shows Partly allowed when only some data types are allowed.

### Fixed
- Open in Obsidian is back on the export result.
- Reset export configuration is back on an automation's Output page.
- TalkBack reads automation names while settings are locked.

## [3.5.6] - 2026-11-16

### Fixed
- Run now no longer crashes and waits for the automation switch to finish.
- Large exports no longer freeze the app or run out of memory.
- JSON exports no longer crash on an invalid value.
- Fixes a crash when closing a schedule picker.

## [3.5.5] - 2026-11-16

### Fixed
- Fixes a crash after updating or restarting your phone when a scheduled export uses a long custom template.

## [3.5.4] - 2026-11-16

### Fixed
- Scheduled exports work again for automations set up before 3.5.2. If one shows Paused, switch it back on.
- The Archive no longer shows two "Default" lanes; the app-wide schedule now appears as "Current settings".

## [3.5.3] - 2026-11-16

### Added
- If no email or feedback app can open, you can copy a local report instead.

### Changed
- Export now names any selected data Health Connect won't let Health.md read, such as Sleep, and offers Grant access.
- Setup, endpoint and receiver screens are now translated into all supported languages.

### Fixed
- Raw API Snapshot (NDJSON) is available as an export format again.

## [3.5.2] - 2026-11-10

### Changed
- Refreshed Archive, Automations and Settings, with your first automation created during setup.
- Your first export is free. Existing Lifetime and grandfathered access is preserved. <!-- play -->
- Accessible paywall, clearer purchase restore and reliability improvements. <!-- play -->

## [3.5.1] - 2026-11-10

### Added
- New Signal paywall introduces your archive, trial, and plan choices. <!-- play -->

### Changed
- Improved purchase restoration and revoked-access handling. <!-- play -->

## [3.5.0] - 2026-10-30

### Added
- Choose weekly or yearly subscriptions with a 7-day free trial when eligible, or a one-time Lifetime purchase. <!-- play -->

### Changed
- Existing Lifetime and grandfathered access is preserved. <!-- play -->
- Active access is required before setup and exports; the free-export allowance is retired. <!-- play -->
- Clearer purchase status, scheduling guidance, and renewal terms. <!-- play -->
