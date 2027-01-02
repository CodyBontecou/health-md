# Changelog

All notable changes to Health.md will be documented in this file.

This file is also the in-app What's New. Notes for the next release go straight under
`## [X.Y.Z]`, with no `[Unreleased]` section: the app hides any entry newer than the version it
runs, so pre-written notes stay invisible until a build reporting X.Y.Z runs. A date
(`## [X.Y.Z] - YYYY-MM-DD`) is optional. CI requires an entry for the current `MARKETING_VERSION`
(`scripts/ci/check_changelog_versions.py`).

## [4.1.9]

### Added
- On iPhone, the clinician report can now list your lab results from Apple Health: date, test, result, reference range and the lab's own flag. Turn on Lab results when you make the report.
- On iPhone and Mac, Health.md now speaks Danish, Finnish, Norwegian Bokmål, Polish and Swedish. iPhone and Apple Watch widgets and Siri phrases are translated into these languages too.

### Fixed
- On Android, automations that count sleep on the day your morning ends now use your chosen date format in Markdown, Obsidian Bases and CSV files.

## [4.1.8] - 2026-12-30

### Added
- On iPhone, tap Open in Obsidian after exporting to a folder on your device to go straight to your notes.
- On Android, you can package a folder export as a single zip file.
- On Android, you can create your own date pattern for the dates in your exports, with a live preview as you type.
- On Android, you can add a prefix to the names of the files each automation exports.
- On Android, scheduled automations can include today's data along with previous days.
- On Android, you can choose whether an automation waits its turn or skips a run when the previous one is still going.
- On Android, folder and Google Drive exports can include a data dictionary file that describes your exported health data.
- On Android, you can now export a single summary file covering your whole date range alongside your daily files.
- On Android, you can choose to export only the range summary and skip the daily files.
- On Android, scheduled automations can now update only the days whose health data changed instead of rewriting every recent day.
- On Android, the Schedule page now shows details of the last run and has a Re-export everything option for a full refresh.

### Changed
- On Android, you can now pick, add or edit saved API endpoints right on an automation's Output page instead of typing a URL.
- New Android installs now use the same body measurement and reproductive health folder names as iPhone, while existing installs keep their current folders.

## [4.1.7] - 2026-12-29

### Added
- Workout exports from iPhone now include your Apple Fitness effort scores, both the ones you rate and Apple's estimates, in Markdown, CSV and JSON.

### Changed
- The Mac app now blocks websites open in your browser from reaching its local connection, helping keep your health data private.

### Fixed
- On iPhone and iPad, a scheduled export that iOS pauses midway now finishes or retries the next time Health.md wakes, and a reminder tells you if it couldn’t finish.
- On iPhone and iPad, coming back to Health.md now always retries scheduled exports that didn’t finish and catches up on missed ones. Before, this could be skipped unless the app started fresh.

## [4.1.6] - 2026-12-26

### Added
- On Android, an automation can now write only to your Obsidian daily note, with no extra files, by turning on Daily notes only in its Formats page.
- With Daily notes only on, Android tells you when a day was skipped because its note was missing or there was nothing to add, and how to fix it.

### Changed
- Nearby sync between iPhone and Mac is more secure: your devices now confirm they are paired with each other before any health data is shared.
- Nearby sync now needs a one-time pairing with the Manual IP pairing code, so update Health.md on both your iPhone and Mac and pair them if you haven't yet.

### Fixed
- Summaries covering several days now show the right average, earliest and latest bedtime when some nights start before midnight and others after.

## [4.1.5]

### Changed
- On iPhone and iPad, the notes saved during setup no longer use up your free export, so you still have one afterwards.

### Fixed
- Schedules that 4.1.2 switched off are turned back on. Days that were missed show as gaps in Archive, where you can export them.
- Scheduled exports now run when notifications are off for Health.md. Before, they could fail to start.

## [4.1.4] - 2026-12-24

### Fixed
- Automations and export profiles that disappeared after updating to 4.1.2 are back, with their schedules and settings.
- Exports no longer fail with "This imported profile is blocked until its destination is explicitly rebound in Health.md" after that update.

## [4.1.3] - 2026-12-23

### Fixed
- The Mac app now accepts exports from an iPhone that has a filename prefix set. If you set one, update Health.md on your Mac to 4.1.3 and exports to it work again.

## [4.1.2] - 2026-12-17

### Added
- Settings on iPhone and Mac now has a Reset Mac connection and export state option that clears stuck exports without touching your other settings.
- On Android, archived days now have an Obsidian tab so you can see how a day's note looks in Obsidian.
- If you still have a renewing subscription, Health.md now warns you before you buy Lifetime so you don't pay twice.
- After you buy or restore Lifetime, Health.md reminds you to cancel your leftover subscription and takes you to where you can cancel it.
- Subscribers can now switch to Lifetime right in the app, and Family subscribers on iPhone and iPad can switch to Family Lifetime.
- On Android, you can now use {YR} in file names, folders and daily note paths for a two-digit year, like 26 for 2026.

### Changed
- Update vulnerable dependencies in apps/wake/package-lock.json
- Messages about a missing vault or a saved vault that needs review now appear in your language.
- Folder and iPhone labels for your export destinations are now translated.
- Your subscription now shows "Renews" with the date when auto-renew is on, and "Ends" with the date when it's off.

### Fixed
- Exports from iPhone to a Mac running Health.md 4.0.1 failed every time after the iPhone updated to 4.1.1. They work again without updating the Mac, unless you set a filename prefix.
- Fixed a crash on iPhone that could happen when the Mac app connected after earlier exports had failed.
- The widget and Apple Watch no longer count your sleep twice when more than one app or device recorded the same night.
- The Terms of Use in other languages now match the current English terms.
- On Android, the text describing the free version and subscriptions is now accurate in English, German and Chinese.
- The Mac app's free version now includes one free export, the same as on iPhone.

## [4.1.1] - 2026-12-12

### Changed
- Blood pressure shows no data despite Health permission (OMRON source)

### Fixed
- Scheduled exports no longer mark a day as done or overwrite its file with partial data when Apple Health is briefly unavailable, and they try that day again on the next run.
- Scheduled exports to a folder no longer get stuck as pending when they were due while your iPhone was locked; they now complete once you unlock it.

## [4.1.0]

### Added
- Clinical Health Records are back on iPhone and iPad: allergies, conditions, immunizations, lab results, medications, procedures, vital signs, clinical notes and coverage, plus CDA documents and verifiable clinical records (Apple's shareable vaccine and lab records). They are opt-in: Apple's Health Records prompt appears only after you turn on Clinical Records or Clinical Documents in an automation's metrics, never in the general Apple Health permission request.
- API Sync on Apple Watch: tap Sync Now to send yesterday and today (steps, active energy, exercise, stand hours, resting heart rate, HRV and blood oxygen) from your Watch straight to your API endpoint, without your iPhone. Set the endpoint on the Watch, or use Send to Apple Watch in the iPhone's API endpoint editor. Uploads that don't get through are kept for Retry, and only to the same endpoint.

## [4.0.2] - 2026-11-30

### Added
- Date property format: a new EU Dash preset (13-01-2026), and a Custom pattern built from the filename placeholders, such as `{day}-{month}-{year}`, with a live preview. It sets the frontmatter `date` value and the date in JSON and CSV exports. An empty or invalid pattern writes the ISO date (2026-01-13), and existing settings don't change (#452).

### Changed
- Scheduled exports can update only the days whose Health data changed since the last run (#457).
- The automation's metric selection alone decides which metrics go into a note. Customize format names each metric's fields and, per metric, chooses whether they go into frontmatter as a property or stay as text in the note (#465, #471, #514).
- Spanish translation completed and refreshed (#344).

### Fixed
- Paid owners no longer see "Free Export Limit Reached" from a scheduled export or Shortcut. A background purchase check that comes back empty keeps a saved Lifetime or subscription entitlement (#429), Shortcuts use the same access rules as scheduled exports (#515), and when access can't be confirmed in the background the export waits and asks you to open Health.md instead (#414, #516).
- Customize format: the "Workout Details and Metadata" switch is back in the Markdown body section, so you can turn the workout Details and Metadata tables off again (#167). A choice made before 4.0 is kept.

## [4.0.1] - 2026-11-22

### Changed
- The App Store page shows screenshots of the redesigned app on iPhone, iPad and Mac.
- Updating straight from 3.x to 4.0.1 shows the 4.0 What's New sheet. Anyone who already saw it on 4.0.0 doesn't see it again.

### Fixed
- Apple Watch: the dashboard showed German labels when the watch language was English.

## [4.0.0] - 2026-11-21

### Added
- A redesigned app with Liquid Glass styling on iPhone, iPad, Mac, Apple Watch, widgets and the Live Activity. iPhone and iPad are organized around Archive, Automations and Settings, with Export now always one tap away.
- Archive: a month or week calendar that fills a square for each exported day, a next-run card, the number of gaps, and a day page that shows the file each automation wrote for that date. Unfolded iPhone and iPad show the calendar beside the day.
- Needs attention: Archive lists problems such as an unavailable folder, an offline Mac, a failing API endpoint or an automation that failed twice in a row, each with its fix.
- Automations: each saved export reads as a sentence, with a live preview of the file it will write. Run now, Duplicate, Pause, Use in Shortcuts and a Recommended metrics preset are on every automation.
- Export now: export yesterday, the last 7 or 30 days, or custom dates, with an estimate of the files that will be written and a warning before large exports. When it finishes, the result card shows what was written and where.
- New onboarding: choose metric packs, connect Apple Health, choose a folder or API endpoint, then preview and save your past week as notes. Your first export is free.
- A reminder two days before a renewing free trial ends.
- Saved API endpoints that several automations can share, with a connection test.
- Sleep day setting: keep the noon-to-noon window (Night begins, the default) or assign each night's sleep to the date you wake up (Morning ends).
- Detail by category: keep a default detail level and override it per category, for example detailed sleep with summarized heart rate. Detailed sleep stages now name their source when you have more than one sleep tracker.
- Include today for schedules: end each look-back range on today instead of yesterday.
- ISO week folders and filenames: new `{week}` and `{weekYear}` placeholders and a "By Year and Week" folder option.
- Archive widget showing this month's archived days and a 14-day coverage strip.
- An optional Sunday reminder, shown only if notifications are already allowed, that counts this week's Archive gaps; tap it to backfill.
- Select or clear a whole metric category with one checkbox.
- Google Drive as an export destination on iPhone and iPad. Pick a folder in Google's Picker; Health.md requests only the `drive.file` scope and uploads straight from the device to Drive.
- Mac: exports received from your iPhone appear in Home, Activity and History.
- Restore Purchase on the onboarding step that turns on daily exports.

### Changed
- On iPhone and iPad, setup and your first 7-day export no longer require paid access. Scheduled exports still need an active trial, subscription or Lifetime access. The macOS companion stays free.
- Export history and retry now live in the Archive and the export result card.
- Clinician report periods are now 30 days, 90 days, 6 months or Custom.
- Mac: a single-column home and a redesigned menu bar.
- Apple Watch: refreshed dashboard order and complication.

### Fixed
- Custom date ranges can move earlier or later after a previous custom export.
- Daily-note merges write only the frontmatter fields you selected, and explain when two fields would use the same name.
- Manual exports skip days that have no data instead of writing empty Lossless files.
- Feedback reports explain how to recover when a report can't be sent.
- Fields in this note shows a field as checked only when the daily note will contain it. Checking a field also turns it on in Format → Custom, so a field switched off there earlier no longer drops a metric you just picked.
- The Daily notes page accepts a filename with folders, such as `{year}/{month}/{date}`. A pattern like this from an earlier version no longer blocks every change on the page, including the folder.
- Export Preview shows a daily note's path once, without repeating the date folders from its filename.
- Mac: pairing with an iPhone again after a disconnect works.

## [3.5.0] - 2026-10-30

### Mac companion
- Sandbox both bundled CLI helpers for Mac App Store distribution. Mac-managed folders and stdout remain available; arbitrary-path direct file exports use the standalone CLI.

### Privacy
- Removed custom in-app usage analytics and advertising attribution. Earlier service records and essential connected services retain their separate disclosures.

### Changed
- Weekly and yearly subscription options with a seven-day free trial for eligible customers, alongside one-time Lifetime access; Apple Family plans use native Family Sharing.
- On iPhone and iPad, active trial, subscription, or permanent access is required before setup and exports. Existing Lifetime and grandfathered access is preserved; the macOS companion remains free.
- Purchase-status labels and scheduling guidance distinguish subscriptions from Lifetime access.

## [3.4.5] - 2026-10-28

### Added
- EU Dot (DD.MM.YYYY) date format, saved across launches and included in shared setups on Apple and Android.
- WHOOP connection for recovery, strain, sleep, and workout exports.

### Changed
- Sleep-date guidance explains which night each export covers.

## [3.4.4] - 2026-10-27

### Added
- Guidance after a successful export helps you export again or set up a schedule.
- Apple Ads campaign attribution on iPhone and iPad measures which campaigns lead to purchases. Only bounded campaign dimensions are joined to pseudonymous purchase outcomes; health data and purchase events are never sent to Apple Ads. Attribution tokens go directly to Apple and never reach Health.md servers.

### Changed
- The free plan includes five export actions, shared by manual and scheduled exports.
- Updated privacy disclosures and localized App Store descriptions explain campaign-to-purchase measurement.

### Fixed
- Today Refresh success notifications report the exported day count instead of incorrectly saying yesterday.
- Improved export history, connection recovery, and the export file browser.

## [3.4.3] - 2026-10-07

### Fixed
- Export-profile schedules restore their notifications when you reopen the app and avoid duplicate catch-up attempts.
- Improved scheduled notification setup and recovery after temporary delivery errors.
- Upgrade reminders correctly show how many free exports you have used.

## [3.4.2] - 2026-09-17

### Changed
- Onboarding is now five steps: the Obsidian plugin promo moved onto the sample-export screen as a link card, the blocking unlock step was removed, and "Use a Shared Setup" became a quiet link on the welcome screen.
- After the first export preview closes, a single optional paywall screen is offered once per install instead of gatekeeping setup.

### Added
- Soft upgrade reminders after the 3rd and 7th free exports, with new `pricing_upgrade_prompt_shown/tapped/dismissed` analytics events (quota-derived milestone, no schema change). The free-export limit stays at 10.

## [3.4.1] - 2026-09-09

### Added
- Export-profile schedules can optionally refresh the current day's in-progress export every 3, 6, or 12 hours while keeping completed-day runs separate.

### Changed
- Improved VoiceOver semantics, keyboard focus, touch targets, scrolling, and large-text reflow throughout onboarding, export setup, metric selection, schedules, formatting, and connection screens.
- Export history presents generated-file totals, retries, and informational workout-plan notes more clearly.

### Fixed
- Scheduled export profiles now re-export their full configured lookback on every completed-day occurrence, including API Endpoint targets. A daily 14-day lookback no longer shrinks to only the newest day after a successful run. Today Refresh remains separate; duplicate wake-ups do not repeat successful occurrences, and retries keep only unresolved dates even after schedule edits.

## [3.4.0] - 2026-09-06

### Added
- Share My Setup (v2) under Settings → Configuration: package your export profiles — metric selection, formats, and naming/organization choices — into one bounded portable file (≤ 4 MiB, no health data, credentials, device pairings, or runtime state) and hand it to your other device or a friend. A v2 document can carry multiple profiles; the recipient reviews exactly what will change, applies it as a transactional Add or Replace, and can Undo once. Imported profiles land blocked until their destination is rebound locally (concrete folder, verified API endpoint, or confirmed Mac pairing), imported schedules stay off, and endpoints arrive without credentials. In-flow endpoint binding and live connected-Mac confirmation are part of the import flow, deleting a profile compacts the sidecar state, and older v1 shared-setup files are rejected as an unsupported version (the v2 codec is the only writer).

### Changed
- Export details on iPhone now show the Retry Export action at the top of the sheet, above the overview and any failure lists, so a large failed export no longer requires scrolling through every failed date to reach Retry. The failed-dates list is also capped to the first 8 rows with a "+N more" summary line, matching the Android history detail (Android's two-pane detail likewise places retry directly under the title).

### Fixed
- Daily scheduled exports driven by an export profile no longer skip the day after every successful run. Catch-up date math treated the run day itself as already exported ("nothing to catch up"), so a daily 8:00 schedule ran only every other day and the run day's data was never exported by the schedule; users had to export those days manually. Catch-up now starts at the run day — matching the legacy schedule and macOS paths — so each occurrence exports the prior day's data (user report 2026-09-05).
- Scheduled and manual local exports now record an authoritative generated-file count in Export History. Both orchestrator paths and the pinned Rust range path dropped the per-day write counts, so every scheduled run displayed the legacy "Exported 1 of 1 data day(s)" summary with no file count — a run that wrote files was indistinguishable in history from one that wrote none. History now shows "N generated file(s) from M data day(s)" (including the data dictionary) for scheduled, Shortcut, and manual runs.
- A workout whose attached WorkoutKit plan cannot be decoded by the device (opaque `WorkoutKit.ImportError error N`) no longer permanently degrades every export containing it to "Partial". Because the workout and all of its samples — routes included — export successfully and only the optional structured plan is omitted, the warning is now informational: the export status is Success while the omission remains visible and copyable in Export Details under an "Export Notes" section (info icons instead of warning triangles). Warnings that reduce captured data still mark the export Partial. iPad section labels now localize through the shared string catalog like iPhone and Mac.
- The informational workout-plan fix now covers every export surface. Direct iPhone→CLI/Mac transfers no longer record "Partial" in Export History for informational-only warnings (the aggregate operation counts now exclude them, and the plan omission is listed under "Export Notes" like local exports), a full-success transfer whose only warnings are informational no longer reports the invalid `partial_success` outcome with zero failed dates that CLI receivers reject, immediate post-export status messages and the export preview show informational notes as "Note:" entries instead of warning banners, and a plan that loads but cannot be re-serialized (`:workoutPlan:dataRepresentation`) is classified identically to a plan that fails to load. Wire payloads, day-level manifest statuses, and CLI aggregate warning counts are unchanged.
- Mac destinations receiving a pinned range transfer now count the committed data dictionary in the transfer's generated-file total; the durable journal previously recorded one file fewer than was written whenever the range included a dictionary.

## [3.3.0] - 2026-09-03

### Added
- RFC-0005 P2 wake notifications: an opt-in Direct CLI Access setting registers a per-pairing wake key with the notifications worker and forwards the enrollment to the paired CLI, which can request one visible "requesting data" push while its wake window holds. The setting is off by default, and health data never touches the worker.

### Changed
- Direct CLI QR and manual onboarding now use the same high-entropy 20-digit pairing code as Android through shared pairing selector 3; six-digit Apple pairing remains only as a legacy CLI fallback.
- The iPhone Sync tab now separates Mac Destination and CLI setup with a top-level selector, so Direct CLI Access is available without scrolling through Mac configuration first.

## [3.2.1] - 2026-08-30

### Added
- Schedule Export History now retains and displays the export profile and privacy-safe folder or API destination used by scheduled profile runs, including durable retries, instead of resolving the profile's current destination when the row is opened later.

### Fixed
- Choosing or replacing an iPhone export folder now updates the active export profile only after the folder bookmark is saved successfully, so a cold relaunch can no longer restore an older profile destination and make the newly selected folder appear disconnected. Profile activation, scheduled exports, and Shortcuts now share one verified bookmark-refresh path for both local “On My iPhone” folders and identity-less File Provider folders such as iCloud Drive and Dropbox; a denied replacement keeps the prior valid destination.

## [3.2] - 2026-08-28

### Added
- Exports can now be cancelled while running. One top activity banner owns export progress and cancellation for scheduled, Shortcut, and manual exports: Stop cancels only the running attempt, so completed dates stay completed, unresolved dates stay retryable, and schedules remain enabled. Concurrent exports cannot finish or cancel each other because cancellation is operation-scoped and results are matched by operation ID. Scheduled Mac exports cancel over the wire (macExportCancel) with a grace window that preserves exact completed dates before the conservative fallback queues the full unresolved range, and Shortcut residual dates keep their original calendar timezone. Cancelling with zero progress records neither failure nor export quota; partially completed work records neutral history exactly once. Manual export progress moved into the same banner, replacing the duplicate bottom progress bar and stop button.
- Export Data Detail now separates **Detailed Time-Series** from **Lossless Health Records**. Detailed Time-Series restores selected per-sample heart rate, HRV, blood oxygen, respiratory rate, blood pressure, blood glucose, and sleep-stage output without capturing the much larger canonical HealthKit source archive. Summary, Detailed Time-Series, and Lossless presets are available in the Export tab and editable export profiles; existing on/off settings and queued work migrate without changing behavior.

### Fixed
- Direct CLI Access now detects half-open connections left by computer sleep, process termination, or network changes and reconnects automatically while Health.md remains foregrounded, instead of requiring a manual disconnect or repeated Pair tap before later commands.
- Local folders on "On My iPhone" storage no longer lose their saved selection on every restart. Export-profile destinations now persist the folder's persistent identity evidence (volume UUID + file identifier) alongside the bookmark and use it when adopting a profile at launch, on profile switch, and for Shortcuts and scheduled runs — so identity-bearing local volumes rebind across path drift through an identity match, exactly like the cloud-provider behavior fixed in 3.1.1, instead of failing verification and demanding re-selection (which had broken automatic exports and Shortcuts until the folder was re-picked). Destination rows saved before this fix heal their identity evidence automatically through the bookmark round-trip on first adoption; a confirmed identity mismatch still fails closed.

## [3.1.1] - 2026-08-25

### Fixed
- A failed scheduled export whose target is an API endpoint with no configured URL now records and displays "API endpoint not configured" with matching recovery guidance, instead of the misleading "Export failed: Unknown error" while the real reason was buried in the details. Export history failure reasons also now tolerate values written by newer app versions, so an unrecognized reason no longer makes the whole history unreadable.
- The iPhone export-completion toast no longer shows a successful local export in error red. Success was inferred by checking whether the status text started with "Exported"/"Updated", which the generated-file/data-day success summary never does (and which localization breaks entirely); full-success statuses now carry an explicit recorded outcome, restoring the success styling along with the persistent toast and its Preview/Browse actions.
- Selecting the iCloud Drive root (or other file-provider roots) no longer displays the raw provider identifier `com~apple~CloudDocs` — whose tildes render like strikethroughs around "apple" — as the vault name. Destination names now prefer the localized name Files shows ("iCloud Drive").
- Export folders on cloud file providers (iCloud Drive, Dropbox, and similar) no longer lose their saved selection on cold starts. Bookmarks for folders whose volume never reports persistent file identifiers now rebind to the provider's current path and refresh the saved metadata when resolution succeeds with security-scoped access, instead of demanding manual re-selection on every launch — which had broken automatic exports and Shortcuts until the folder was re-picked. A confirmed persistent-identity mismatch is still blocked outright, identity evidence appearing on only one side of a move still requires review, and newly selected folders now store their trusted path through the same bookmark round-trip that later verifies it, eliminating save/verify normalization mismatches.

## [3.1] - 2026-08-22

### Added
- Export profiles can now be fully edited in one place: a new profile editor (pencil button on a profile's detail, or the same form for creation) edits name, target, destination folder or endpoint, output formats, write mode, filename/folder templates, format folders, zip, data dictionary, lossless records, summary-only, roll-ups, Daily Note injection, and individual-entry settings, with the full Health Metrics picker one tap away — no need to activate the profile and hunt through the Export tab. The destination section includes a true system folder picker ("Choose New Folder…") and an inline "Add Endpoint…" form for new API endpoints (URL + Keychain-stored bearer token), so destinations can be created right in the editor instead of choosing only among previously used ones; picking a folder or endpoint doesn't disturb the live Export-tab destination until the edited profile is saved and active. Editing the active profile keeps the Export tab in sync immediately; editing other profiles never touches live state. The live overlapping-export warning tracks every in-flight change.
- Creating a new export profile now opens a small setup form (name, target, destination folder) before anything is saved, with a live warning when the chosen destination and the current output templates would write the same files as another profile — since profile names never appear in file paths, the later run would silently overwrite the earlier one. The warning updates as you change the folder, and the profile's detail page keeps a standing overlap notice naming the other profiles until their folders or templates diverge. Connected Mac profiles are compared against the shared Mac destination; API endpoint profiles never trigger it.

### Fixed
- Persisted export-history file counts now share one cross-category budget instead of being clamped per category, so absurd per-category counts can no longer inflate the persisted generated-file total beyond the supported bound. Breakdowns whose counts were reduced by the budget are marked with an explicit truncated flag so readers can tell exact totals from budget-limited ones. Older aggregate-over-budget history is migrated conservatively instead of making the full saved history unreadable, and mixed-version readers no longer treat capped counts as exact.
- Preserved scheduled-export retries (device-locked or partial runs) are no longer destroyed moments after being advertised. A post-run re-arm, a schedule edit, or disabling automation now cancels only fallback notifications that have not fired yet; a preserved retry and its recovery notification survive until satisfied or the schedule is re-enabled fresh — including retries preserved seconds earlier, and even if the app is interrupted mid-run. The armed 60-second fallback is also defused the moment its retry starts, so it can no longer surface mid-run. Two profiles (or a profile and the legacy schedule) firing at the same minute no longer overwrite each other's stored retry, which previously turned one profile's recovery notification into a dead tap.
- An enabled legacy single schedule and enabled export-profile schedules now both run automatically. Background wake-ups, HealthKit delivery, and the worker's silent push run due profile occurrences and the legacy schedule's due occurrence together, instead of the legacy schedule only being able to fire notifications that required a manual tap.
- A profile's preserved retry from before its schedule was re-enabled is discarded instead of silently exporting a stale date window (and consuming an export action) on the next app open.
- Two profiles' retries at the same fire minute no longer block each other's in-flight dedupe.
- Tapping a scheduled-export notification no longer fails with "Scheduling is disabled" when scheduling runs through export profiles. The recovery fallback notification armed for a profile occurrence now carries that profile's identity, dates, and destination, so a tap retries the profile's exact export instead of a legacy request that could never run. Stale pre-profile recovery requests are discarded cleanly (a tap runs due profile work), the worker's silent push now wakes profile schedules instead of being ignored, and the "Scheduling is disabled" message only appears when all scheduling is genuinely off.
- Editing an export profile's schedule (time, cadence, lookback) now updates the next scheduled export immediately — the Schedule tab's next-export status, the background-task wake-up time, and the worker silent-push mirror all re-read the just-saved entry instead of serving a stale cached snapshot until an unrelated refresh.
- Tapping a scheduled-export recovery notification on a cold launch no longer surfaces an unexpected bare "Export Failed" alert (or silently does nothing). Every drained pending export — whether triggered by the notification tap, an app-active catch-up, or a Connected Mac handshake resume — now presents through the in-app scheduled-export activity banner, including live progress, and the tap can no longer double-run the same request.
- Workouts whose attached WorkoutKit plan cannot be decoded by the device (surfacing as an opaque `WorkoutKit.ImportError error N` partial-export warning) now explain in plain language that the workout and all of its samples exported successfully and only the optional structured plan was omitted, with the likely cause. Partial-export warnings in iPhone, iPad, and Mac export history now wrap fully and can be selected and copied for bug reports.

## [3.0.5] - 2026-08-09

### Added
- Added private, on-device clinician reports on iPhone and iPad with inclusive 7-, 30-, 90-day, and custom date ranges; 11 focused health metrics; previewable summaries and readings; an optional display name; and accessible Letter or A4 PDF output.
- Added an in-app Direct CLI QR scanner with camera-permission recovery, strict private-LAN/Tailscale payload validation, and automatic pairing after a valid scan.

### Changed
- Scanning a Direct CLI or MCP pairing QR from **Sync → Direct CLI Access → Scan Pairing QR** now starts the authenticated connection immediately, with no second **Pair** tap. External custom-URL opens no longer authorize pairing.
- The Mac app is now fully localized in every supported language, with a clearer dashboard and layouts that preserve longer localized labels and status details.

### Fixed
- New Direct CLI trust remains provisional until a valid peer hello; incomplete, cancelled, duplicated, expired, or interrupted QR handoffs restore previous trust and endpoint settings.

### Privacy and Security
- Clinician report generation stays on-device. Temporary report files remain private until an explicit share or save action, and missing or partial readings are labeled instead of inferred.

## [3.0.4] - 2026-08-03

### Added
- Added complete app localization for German, Spanish, French, Italian, Japanese, Korean, Dutch, Brazilian Portuguese, and Simplified Chinese, including export, scheduling, formatting, preview, tracking, and Mac-destination flows.
- Added localized nine-slide iPhone App Store screenshot sets for every supported non-English locale.
- Added a default-on **Write Data Dictionary** export setting on iPhone, iPad, and Mac. Turning it off keeps ordinary Markdown and other selected exports while omitting `_healthmd_data_dictionary.json`, including from ZIP archives and Connected Mac jobs. Older connected peers must be updated before they can honor suppression.
- Added transparent **Privacy & Analytics** disclosures on iPhone, iPad, Mac, and onboarding for automatically collected, pseudonymous product events and their strict health-data exclusions.
- Added privacy-safe onboarding skip milestones, purchase-source attribution, paywall CTA tracking, and coarse Mac onboarding/destination-setup milestones without collecting health values, export contents, or paths.

### Changed
- New installs now default **Lossless Health Records** off so the first export uses the faster summary-only path. Existing explicit on or off choices remain unchanged, and lossless canonical source capture remains available as an opt-in.
- Onboarding now prioritizes Apple Health and folder setup while keeping explicit skip actions, presents the free allowance as a full-width secondary choice, offers Ready-screen repair actions, and opens a preconfigured first-export preview on completion.
- Manual and scheduled exports now share the same free-export allowance.
- Removed retired hosted-account and remote-MCP surfaces so the product remains focused on local files and direct device connections.

### Fixed
- Enabled exports to start directly from mobile preview flows.
- Restored API endpoint preview and export events in first-party activation analytics.
- Restored the visible Preview and Export Data actions on iPad; the actions had been placed in a navigation toolbar that the iPad export screen hides.
- Replaced the generic export error shown for an empty Apple Health store with a guided **No Health Data Found** state on iPhone and iPad, including date-range, permission, and Apple Health guidance.

## [3.0.3] - 2026-07-31

### Changed
- New installs now default **Lossless Health Records** off so the first export uses the faster summary-only path. Existing explicit on or off choices remain unchanged, and lossless canonical source capture remains available as an opt-in.
- Temporarily removed Clinical Health Records access from App Store builds, including its managed entitlements, permission prompt, selectable metrics, and direct-query catalog. Ordinary Apple Health metrics and lossless source-sample exports remain available.

### Fixed
- Restored the visible Preview and Export Data actions on iPad; the actions had been placed in a navigation toolbar that the iPad export screen hides.
- Replaced the generic export error shown for an empty Apple Health store with a guided **No Health Data Found** state on iPhone and iPad, including date-range, permission, and Apple Health guidance.
- The iOS exported-file success view now stays hidden during multi-file exports and appears after the complete export finishes.
- Stopped the Mac app from accessing Keychain during ordinary launch. Retired local-agent cleanup now removes only legacy files, and encrypted context status loads only after an explicit request in Mac settings.
- Corrected weekly, monthly, and yearly roll-up output estimates to account for format-specific file sizes, the full data dictionary, and complete calendar windows. Summary-only exports now show their expanded source-day workload and report progress across those source days.
- Prevented Connected Mac file exports from failing when the separate encrypted query-context cache is unavailable. Small summary records now spool off the iOS main actor and flush in bounded batches to reduce UI stutters during large roll-up preparation.

## [3.0.2] - 2026-07-23

### Added
- Added the `{YR}` filename placeholder for two-digit years, enabling daily-note names such as `10-07-26` across export filenames, folder templates, and Daily Note Injection.
- Added a loopback-only local query/evidence API, encrypted on-Mac health context storage, CLI commands, and a sandboxed `healthmd-mcp` helper. Requests carry their metric, source, date, detail, and operation scope directly without profiles, registrations, grants, or credentials.
- Added directly scoped, resumable iPhone context acquisition for exact ranges and all available Apple Health history without creating export files or consuming file-export quota.
- Added `healthmd metrics` and high-level `healthmd query` commands that can acquire and query exact Apple Health metrics without changing saved iPhone export settings or requiring credential setup.
- Added `healthmd extract` as the canonical-data happy path for users and shell agents: date/metric/category/source/detail selection is pushed to iPhone before HealthKit reads, optional object/JSON-Pointer projection is applied afterward, and results preserve ordinary `healthmd.health_data` v7 objects plus explicit protocol receipts rather than exposing the durable transport envelope.
- Added `healthmd doctor`, the local `/v1/agent/readiness` route, and the `healthmd_doctor` MCP tool for actionable encrypted-cache and iPhone readiness without exposing health values.
- Added high-level workout, metric-coverage, explicit period-comparison, and factual training-evidence commands plus dedicated typed MCP tools backed by the existing bounded query contracts.
- Added first-class sleep-session queries with stable IDs, local timezone and cross-midnight dates, nap/overnight classification, fixed session-relative windows, stage completeness, observed/untracked duration, adjacent-day physiology coverage, explicit exclusions, and matching CLI/MCP surfaces.
- Added deterministic workout-to-preceding/following-sleep alignment with stable IDs, timing gaps, fixed sleep windows, physiology sample counts, coverage/exclusions, and explicit non-causal safety wording across query, CLI, and MCP surfaces.
- Added `healthmd.requested_scope_completion` v1 plus separate `requested_scope_status`, `corpus_status`, and aggregated `unrelated_skips`, preventing unrelated capture branches from falsely downgrading complete scoped queries.
- Added high-level `--all-pages`, `healthmd.cli_query_receipt` v1, stderr JSONL progress, opt-in table output, safe summary-only `--reuse-covered`, metric-aware coverage, and MCP `all_pages` traversal with receipts.

### Changed
- WHOOP, Strava, and local query result traversal now continues through provider cursors/pages instead of fixed total-result limits, while preserving units, source provenance, coverage, missingness, and capture diagnostics.
- `healthmd.health_data` is now documented and enforced as the single public health-data source of truth; raw/job/query envelopes are protocol metadata and typed query outputs are derived compatibility views over a disposable index.
- Fresh local acquisition uses the metrics, sources, dates, and detail supplied by each request, and HealthKit permission readiness is checked only for the requested ordinary types.
- Sleep-session/alignment commands now acquire lossless canonical stage intervals by default, de-duplicate overlapping stage sources for asleep totals, and report aggregate-only cache without claiming interval coverage.
- Automatic CLI/MCP page traversal now enforces aggregate memory ceilings; table output labels itself lossy and retains completion, coverage, source, limitation, and skip diagnostics.

### Privacy and Security
- Local query routes accept only canonical HTTP loopback URLs and validated loopback peers. Loopback is the complete access boundary; there are no query credentials or saved access profiles. Stable integrity-protected cursors, strict direct-scope validation, bounded pages, and AES-GCM context retention fail closed.
- Sleep/comparison technical date ranges are included explicitly before adjacent blobs are decrypted, and fresh scope completion requires every requested metric/source/day cell to come from blobs mutated by that refresh so stale cache or another provider cannot mask failures.
- Existing installations remove retired Agent Access/Profile files and their dedicated Keychain service once without touching encrypted query context, connected-provider credentials, or manual-IP secrets.

## [3.0.1] - 2026-07-21

### Added
- Added trusted manual IP reconnects so a paired iPhone and Mac can reconnect securely without entering a new pairing code each time.

### Changed
- Made large and multi-year connected iPhone-to-Mac exports durable and resumable, with incremental file writing to reduce memory pressure.
- Improved connected Mac handling for Daily Notes Only, custom schedules, interrupted jobs, and preserved export dates.

### Fixed
- Improved recovery details and retry behavior for failed or interrupted connected exports.

## [3.0] - 2026-07-20

### Added
- On iPhone and iPad, added custom scheduled export cadences with configurable day, week, or month intervals and a start date, supporting schedules such as every other day or monthly.
- On iPhone and iPad, added **Daily Notes Only** for filesystem exports, allowing Health.md to update or create Obsidian daily notes without generating aggregate files, ZIPs, roll-ups, individual entries, provider sidecars, or a data dictionary. The mode works for local, scheduled, Shortcut, CLI-triggered, and Connected Mac exports with explicit mixed-version safety.
- Added live export schema v6 with an authoritative `healthmd.healthkit_records` v1 archive in JSON and matching canonical JSON rows in CSV. Existing daily summaries remain available.
- Added complete public source capture for ordinary quantities/categories, blood-pressure and food correlations, workouts/routes/events/activities/statistics/associations/effort/WorkoutKit plans, specialized records, State of Mind, medications, Activity summaries, characteristics, clinical/FHIR/CDA/verifiable/vision records, and exact attachments.
- Added explicit capture/query outcomes, ownership, metric attribution, relationships, warnings, and partial-failure diagnostics so incomplete capture cannot appear complete.
- Added strict `canonical_source_records_v1` CLI output with per-day/capture summaries and opt-in `--allow-partial` exit behavior.

### Changed
- Limited Full Access purchases to the approved one-time Individual Lifetime, Family Lifetime, and Family Upgrade options for this release.
- Renamed the user-facing Time-Series Data setting to **Lossless Health Records**. It defaults on for new installs; existing explicit off choices are preserved and remain summary-only. The internal compatibility key remains `includeGranularData`.
- JSON is the complete source representation. CSV carries the same canonical records; Markdown and Obsidian Bases intentionally remain readable summaries with capture counts and diagnostics.
- Individual Entry Tracking now derives entries from canonical source UUIDs whenever an archive exists instead of substituting daily aggregates for failed or empty source queries.
- Canonical records use strict source-start day ownership in the captured timezone and never clip raw timestamps. Sleep summaries retain their established noon-to-noon compatibility behavior.
- Schema-v5 and schema-v6 exports and their signature fixtures remain historical. Consumers should branch on version; re-export v5 dates for lossless source completeness and v6 files when corrected v7 summary semantics matter.

### Fixed
- On iPhone and iPad, Export History now makes failed runs explicit, explains the likely cause, suggests the next recovery step, and preserves selectable technical details for clearer bug reports.
- On iPhone and iPad, weekly local scheduling now honors its configured weekday, and delayed scheduled runs retain the logical occurrence date so catch-up does not skip unexported days.
- Added schema v7 to correct `vo2_max` dictionary and period roll-ups, populate canonical units in extended CSV summary categories, and render roll-up dates in the calendar timezone used to form each period. VO2 Max now uses the latest daily measurement as its headline while retaining period min/max/average context; ISO weekly labels now agree with Monday-through-Sunday period IDs.
- Preserved exact quantity statistics/series, category raw values, source revision/OS/device provenance, recursive typed metadata, binary values, relationships, and unknown future values without lossy coercion.
- Corrected VO2 Max carry-forward provenance, Stand Time versus Stand Hours semantics, vitamin/mineral units, and blood-pressure pairing without inferred sessions or averages.
- Deduplication now merges only repeated views of the same UUID or documented external identity; similar-looking distinct records remain separate.
- UUID-free public values no longer receive fabricated UUID/source/device provenance, and clinical records expose stable FHIR content identity separately from unstable HealthKit UUIDs.

### Privacy and Security
- Added encrypted, checksum-validated, size-bounded iPhone/Mac transfers for current file jobs and strict raw CLI results; strict raw no longer falls back to an unbounded whole payload.
- Exact available attachment bytes are base64 encoded with SHA-256 checksums. Source URLs are preserved but never fetched.
- Hardened special authorization/capability reporting and clinical failure logging so unsupported/skipped/cancelled access remains explicit without leaking PHI-bearing error details.
- Documented public-API, HealthKit read-privacy, snapshot/deletion-history, file-size, and final-serialization memory limits.

## [2.9.3] - 2026-07-14

### Changed
- General maintenance and reliability improvements.

## [2.9.2] - 2026-07-13

### Added
- Added versioned export schema v4 with lossless HealthKit workout activity identity across Markdown, Obsidian Bases, JSON, and CSV.
- Added explicit calendar timezone context while keeping complete machine-readable timestamps in UTC.

### Changed
- Recognizes every workout activity in the current HealthKit SDK and preserves readable names, stable sport values, HealthKit cases, and original raw values, including future unknown activities.
- Existing export files remain readable and compatible; re-export dates for the new fields.
- Update the Health.md Obsidian plugin before enabling roll-up summaries or format folders in a mixed-schema vault.

## [2.8] - 2026-07-06

### Fixed
- Fixed weekly, monthly, and yearly roll-up summaries inside archived and zipped exports.
- Improved Mac export handling so roll-up settings are preserved more consistently when iPhone prepares the data.
- Hardened roll-up Markdown escaping for metric names, metadata, and summary tables.

## [2.6] - 2026-06-29

### Added
- Added a Mac CLI surface for installing `healthmd`, checking readiness, and triggering iPhone Apple Health exports from Terminal or automation.
- Added Mac-to-iPhone export requests for yesterday, recent-day, and custom-date-range exports when the iPhone app is open and connected.
- Embedded the Health.md CLI operator guide in the Mac app so users can copy supported commands and troubleshooting steps.

### Fixed
- Fixed archived and zipped roll-up exports so weekly, monthly, and yearly summaries are written consistently on iPhone, iPad, and Mac.
- Improved Mac roll-up sync compatibility with the iPhone export pipeline.
- Hardened Markdown and roll-up escaping so metric names, metadata, and generated summaries remain readable in Obsidian and other Markdown tools.

## [2.1.10] - 2026-06-13

### Fixed
- Sleep exports now align with daily journaling expectations: an exported date includes the sleep session that starts that evening and ends the following morning.

## [1.6.2] - 2026-03-21

### Fixed
- HRV export now uses the daily average of all SDNN measurements, matching Apple Health's displayed value

## [1.6.1] - 2026-03-13

### Added
- Full VoiceOver support with proper labels, hints, and values for all interactive controls
- Dynamic Type support so text scales with system accessibility settings
- VoiceOver announcements for schedule changes, sync status, and connection events
- YAML-only mode for Obsidian Bases exports (frontmatter properties only)
- Quarter date placeholder (`{quarter}`) for folder path organization

### Fixed
- Individual Entry Tracking now warns when enabled without selected metrics
- Daily note metadata is preserved when using the Obsidian Bases update method
- Decorative UI elements are hidden from screen readers for cleaner VoiceOver navigation

## [1.6.0] - 2026-03-12

### Added
- New Liquid Glass UI design system
- Improved visual aesthetics with modern macOS 26 styling

### Changed
- Updated to macOS 26 SDK
- Refined user interface components

### Fixed
- Various bug fixes and performance improvements

## [1.5.1] - 2026-02-27

### Fixed
- Fixed Gatekeeper blocking: App is now properly code-signed and notarized by Apple
- macOS users can now install and run the app without security warnings

## [1.5.0] - 2026-02-25

### Added
- First macOS build distributed via isolated.tech
- Sparkle auto-update support
