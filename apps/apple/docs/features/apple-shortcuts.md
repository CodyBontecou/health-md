# Apple Shortcuts

## Status

- **Docs status:** draft
- **Video priority:** high
- **Primary screen:** iOS Shortcuts app; Health.md Export/Schedule settings
- **Source files:** `HealthMd/iOS/AppIntents/*.swift`, `HealthMd/iOS/AppIntents/HealthMdAppShortcuts.swift`, `HealthMd/iOS/AppIntents/ExportIntentRunner.swift`

## What it does

Health.md's seven ordinary App Intents integrate with Apple Shortcuts and Siri so users can export health data, backfill date ranges, retrieve structured health summaries, and toggle scheduled exports. Export Shortcuts use the named profile, or the active profile when Profile is empty. API Endpoint profiles upload through the same API pipeline as manual and scheduled exports without requiring a folder. Folder profiles write to the selected iPhone folder; Connected Mac profiles retain the local-folder Shortcut behavior. The #173 draft now adds two separately gated Mac encrypted-context intents in source; they remain unreleased and unqualified. See the [additive context-automation implementation contract](apple-context-automation.md).

Shortcuts are useful for personal automations like:

- export yesterday’s health data every morning;
- catch up the last 7 days after a trip;
- fetch yesterday’s sleep/steps/HRV and send them into another Shortcut;
- alert yourself if the last export failed;
- pause scheduled exports while traveling.

## Available actions

The seven ordinary actions below remain available. The draft source additionally registers **Refresh Mac Health Context** and **Get Mac Context Refresh Status** with authenticated phone-initiated requests and durable receipts, but they are not released or device-qualified. Do not infer customer availability; qualification and an exact Apple release note are still required.

| Shortcut action | What it does | Parameters | Returns |
|---|---|---|---|
| **Export Yesterday** | Exports yesterday’s HealthKit data. | None | Dialog with success/failure summary |
| **Export Last N Days** | Exports N days ending yesterday, or today when Include Today is on. | Number of days, minimum 1; Include Today (default off); Profile; multi-year ranges supported | Dialog with success/failure summary |
| **Export a Specific Day** | Exports one chosen date. | Date | Dialog with success/failure summary |
| **Export Date Range** | Exports every day from start to end, inclusive. | Start date, end date | Dialog; multi-year ranges supported |
| **Get Health Summary** | Reads headline metrics without writing files. | Date | Structured `Health Summary` entity |
| **Get Last Export Status** | Returns the most recent recorded export result. A locked-device request remains pending until retried, so it is not the current status while pending. | None | Structured `Last Export Status` entity or nil |
| **Set Scheduled Export** | Turns Health.md scheduled exports on or off. | Enabled boolean | Boolean + dialog |

## Siri phrases

Health.md registers a small set of high-traffic Siri phrases to avoid ambiguity:

- “Export yesterday’s health data with Health.md”
- “Run Health.md export”
- “Health.md export yesterday”
- “Export the last week of health data with Health.md”
- “Catch up Health.md export”
- “Get health summary from Health.md”
- “Health.md summary”

The phrases are translated into Danish, Finnish, Norwegian Bokmål, Polish and Swedish in `HealthMd/iOS/AppIntents/AppShortcuts.xcstrings`; other languages use the English ones.

All actions are available in the Shortcuts app even if they do not have multiple Siri phrases.

## Prerequisites

- HealthKit permission granted in Health.md.
- A selected iPhone folder for folder exports, or a configured API endpoint for API profiles.
- At least one export format selected.
- Free export quota remaining or Full Access unlocked when an export runs.
- Turning the scheduled export on or off does not require Full Access; a scheduled request that exports at least one date uses the same free-export allowance as manual and Shortcut exports.
- Mac-context intents in the draft require separate explicit profile binding and authenticated Manual IP sessions; they remain unreleased. Computer-side MCP refresh is a separate, Mac-initiated operation.

## Setup: daily morning export

1. Open Apple **Shortcuts**.
2. Create a new personal automation.
3. Choose **Time of Day**, for example 8:00 AM.
4. Add the Health.md action **Export Yesterday**.
5. Turn off “Ask Before Running” if you want it fully automatic.
6. Save the automation.

This is the simplest Shortcuts equivalent of an automation's schedule.

## Setup: catch up the last N days

1. Open **Shortcuts**.
2. Add **Export Last N Days of Health Data**.
3. Set **Number of Days** to `7` or any larger lookback needed for your corpus.
4. Run the shortcut.
5. Health.md exports the selected lookback window ending yesterday. Turn on **Include Today** to end the same N-day window today instead; `1` exports today alone. Today’s data is incomplete.

For a morning API report, select an API Endpoint profile, set Number of Days to `1`, enable Include Today, and run the action from an “Alarm Is Stopped” automation while the phone is unlocked. A missing bound endpoint fails without falling back to another endpoint or writing local files. If HealthKit is locked during an API export, unlock and rerun the Shortcut; API uploads are not placed in the legacy folder-only pending Shortcut queue.

Android automation already honors API profile destinations. Its Last Days action ends yesterday by default; the matching `INCLUDE_TODAY` boolean extra (default false) ends the same N-day window today. Neither option alters daily export schemas, API payload envelopes, or direct protocols.

## Setup: build a health summary shortcut

Use **Get Health Summary** when you want values inside Shortcuts rather than files in your vault.

Example automation:

1. Add **Get Health Summary**.
2. Set Date to **Yesterday**.
3. Use returned fields like:
   - Steps
   - Active Calories
   - Exercise Minutes
   - Walking + Running Distance
   - Sleep Hours
   - Resting Heart Rate
   - Average Heart Rate
   - HRV
   - Workouts
4. Pass those values into another action, such as a notification, message, note, or LLM prompt.

## Example health summary output

Shortcut dialog:

```text
8432 steps, 420 active kcal, 7h 30m sleep, 58 bpm resting HR, 1 workout.
```

Structured fields returned to Shortcuts:

```text
Date: 2026-05-12
Steps: 8432
Active Calories: 420
Exercise Minutes: 45
Sleep Hours: 7.5
Resting Heart Rate: 58
Average Heart Rate: 72
HRV: 52.3
Workouts: 1
```

## Export behavior

Export Shortcuts call the same export pipeline as the app. Sleep is attributed to the night that starts on the exported date, so a morning **Export Yesterday** run includes yesterday's daytime data plus last night's sleep through this morning.

- uses the current iPhone vault/folder;
- uses selected formats and metrics;
- respects filename/folder templates;
- respects write mode;
- records export history;
- counts against the free export quota when successful;
- updates schedule bookkeeping when yesterday is part of the run;
- uploads API Endpoint profile exports and records API history with zero local files; Connected Mac profiles continue to use the local iPhone folder.

## Draft Mac context implementation (not released)

[Issue #173](https://github.com/CodyBontecou/health-md/issues/173) now has additive source for **Refresh Mac Health Context** with an explicit saved profile/date scope and **Get Mac Context Refresh Status** with a recoverable durable request entity. The [implementation contract](apple-context-automation.md) documents authentication, narrow source/detail support, durability and remaining qualification gates. This source change does not establish a released automation contract.

An automation cannot be promised to wake a sleeping Mac, bypass protected HealthKit data, or run without the supported app/session availability conditions. Physical-iPhone personal-automation QA after wake remains required. See the [source investigation and remaining work](../investigations/issue-173-mac-context-shortcuts.md).

**Refresh Mac Health Context** is intentionally different. It freezes the selected profile's metric/detail scope into an authenticated request, uses an explicit date window (30 days by default) or a deliberate All Available History request, and persists the Mac job ID plus pending/completed/failed status on iPhone. Current source checks catalog/query completion and uses the oldest currently readable sample; it does **not** assess OS 27 history authorization or prove full-history access. A successful empty query also cannot prove there is no older data. Apple's OS 27 boundary API identifies limited access, but omitted entries cannot distinguish full access from denied access (or limited access without a known boundary). Prefer an explicit date window when the requested scope matters; it pins dates but cannot bypass HealthKit authorization. Type-scoped assessment, a visible warning, and truthful consumer coverage remain pending under [issue 172](https://github.com/CodyBontecou/health-md/issues/172); see the [investigation](../testing/history-authorization-investigation.md). A disconnect may leave the durable job pending; it never redirects output or silently changes the scope.

## Locked-device behavior

Apple protects HealthKit data while the iPhone is locked and [relinquishes app access about ten minutes after locking](https://support.apple.com/guide/security/protecting-access-to-users-health-data-sec88be9900f/web). A Shortcut that runs shortly after the phone locks may sometimes finish, but an unattended automation cannot rely on that window.

**Allow Running When Locked** only allows Shortcuts to start the action. It does not unlock HealthKit or override its data protection, and granting Health.md app-content access in Shortcuts does not change that restriction.

When a folder export Shortcut encounters locked HealthKit data, Health.md preserves the exact requested dates as pending and posts a **Health Export Needs Attention** notification. Unlock the iPhone, then tap the notification or open Health.md to retry. API export Shortcuts report the locked-device failure and require a rerun after unlocking. There is no supported way for Health.md or Shortcuts to silently bypass locked-device protection.

**Get Last Export Status** reads the most recent recorded export-history entry. A locked-device request is pending rather than complete, so this action may continue to return the previous recorded export until the pending request is retried. Use Health.md’s recovery notification as the authoritative signal for pending work.

## Tips

- Use **Export Yesterday** for daily automations, preferably at a time when the iPhone is normally unlocked, such as in the morning.
- Use **Export Last N Days** for “catch up” automations.
- Use **Get Health Summary** when another Shortcut needs values, not files.
- Use **Get Last Export Status** to inspect the latest recorded result; it does not represent a pending locked-device request.
- Keep Health.md configured first; Shortcuts depend on the app’s saved settings.
- Select an API Endpoint profile to upload from a Shortcut. Use Export now or a scheduled automation to send files to Connected Mac.

## Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| Shortcut says no vault selected | Health.md has not saved iPhone folder access yet | Open Health.md and select an iPhone vault/folder. |
| Shortcut hits the paywall | Free export quota exhausted | Unlock Full Access in Health.md. |
| Scheduled export is enabled but does not run | The shared free export quota is exhausted | Unlock Full Access to resume the schedule, or restore a previous purchase. |
| Automation runs but the export remains pending | The iPhone was locked long enough for iOS to protect HealthKit data | Unlock the iPhone, then tap the **Health Export Needs Attention** notification or open Health.md to retry. **Allow Running When Locked** cannot bypass this restriction. |
| **Get Last Export Status** shows an older run | Locked-device requests remain pending and are not recorded as completed exports | Retry the pending request first; use Health.md’s recovery notification to identify pending work. |
| A large historical export takes a long time | Multi-year HealthKit capture depends on corpus density and selected formats. | Keep Health.md available, leave the iPhone unlocked when prompted, and allow the export to continue while progress is reported. |
| No health data returned | No HealthKit data for that date or permission missing | Check Apple Health and Health.md permissions. |
| Mac context refresh says no Mac is connected | The App Intent has no authenticated live Mac session | Open Health.md on both devices, confirm the expected peer, and retry. |
| Mac context refresh remains pending | The durable Mac job was accepted but the phone locked, disconnected, or exhausted foreground execution time | Open/unlock both apps; check **Get Mac Context Refresh Status** and resume from the Mac readiness/job surfaces. |
| Older history is missing from All Available Mac refresh | Current source discovers only readable samples; read restrictions and absent data cannot be distinguished from those queries | Review access in Apple Health and use explicit dates to pin the request. No limited/unverified authorization warning is implemented yet; OS 27 assessment remains pending in issue 172. |
| Action appears but fails in Simulator | App Intents can be unreliable in simulator builds | Verify on a real iPhone before filming or shipping docs. |

## Video outline

- **Suggested title:** Run Health.md from Apple Shortcuts
- **Hook:** “You can export Apple Health to Obsidian without opening Health.md.”
- **Demo flow:**
  1. Show the Health.md actions inside Shortcuts.
  2. Build a one-tap **Export Yesterday** shortcut.
  3. Build a **Time of Day** automation for every morning.
  4. Run **Export Last N Days** for backfill.
  5. Show an API Endpoint profile upload, and explain that Connected Mac remains a destination for Export now and scheduled automations.
  6. Use **Get Health Summary** and show the returned fields.
  7. Use **Get Last Export Status** to create a failure notification.
- **Key screenshot/recording moments:** Shortcuts action list, Export Last N Days parameter, Health Summary variables, successful export dialog.
- **CTA / next video:** “Next, we’ll use scheduled exports for a fully automatic Health.md workflow.”

## Implementation notes

- `HealthMdAppShortcuts` registers the App Shortcuts visible in the Shortcuts app.
- Export actions delegate to `ExportIntentRunner.run(dates:source:)`.
- `ExportIntentRunner` centralizes paywall checks, iPhone vault access, export orchestration, export history, free quota accounting, and schedule bookkeeping.
- `GetHealthSummaryForDateIntent` returns a `HealthSummary` AppEntity with typed properties.
- `GetLastExportStatusIntent` returns a `LastExportStatus` AppEntity from `ExportHistoryManager.shared.history.first`; pending locked-device requests are stored separately until retried.
- `SetScheduledExportEnabledIntent` can enable or disable scheduling without an entitlement check; each successful scheduled run is accounted against the shared free-export quota.
- Mac-initiated context acquisition already uses `MacIPhoneExportRequestCoordinator` with `.contextStore` and a canonical selection. `supportsRequestScopedContextAcquisition` is not evidence of a phone-initiated refresh action.
- `RefreshMacContextIntent`, `IPhoneContextRefreshRequest`, `GetMacContextRefreshStatusIntent`, and `IPhoneContextRefreshStatus` do not exist in this revision. Adding only registrations would not provide the missing authenticated request/receipt path.
