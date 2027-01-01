# Automation Intents

## Status

- **Docs status:** draft
- **Video priority:** medium
- **Primary screen:** Export (no dedicated screen — driven externally)
- **Source files:** `app/src/main/java/com/healthmd/automation/AutomationReceiver.kt`, `docs/android-automation-intents.md`

## What it does

Tasker, adb, MacroDroid, and other automation tools can trigger Health.md exports through an explicit broadcast receiver: export yesterday, the last N days, one date, or an inclusive range — and read back the last export status as an ordered-broadcast result. The app also ships launcher shortcuts for Export, Schedule, and History.

## Who it is for

- Tasker/MacroDroid users wiring exports into phone routines
- adb/script-driven flows from a computer
- Not for scheduling — use [Scheduled Exports](./scheduled-exports.md) for time-based runs

## Where to find it

1. No in-app screen. Address the receiver explicitly from your automation tool:
   `com.healthmd.android/com.healthmd.automation.AutomationReceiver`
2. Launcher shortcuts: long-press the app icon.

## Prerequisites

- Android 9 / API 28+
- A configured active profile or current export settings. An explicit profile ID/name can select a different saved folder or API destination for the run.

## Setup

1. Configure your export destination and metrics once in the app.
2. In Tasker/adb, send an explicit broadcast (component + action).
3. Use `GET_LAST_STATUS` as an ordered broadcast to read the result. After enabling *Allow automations to read health summaries* in Settings, use `GET_HEALTH_SUMMARY` the same way to read a day's health values without exporting.

## Example output

```bash
adb shell am broadcast \
  -n com.healthmd.android/com.healthmd.automation.AutomationReceiver \
  -a com.healthmd.android.action.EXPORT_LAST_DAYS \
  --ei com.healthmd.android.extra.DAYS 7 \
  --es com.healthmd.android.extra.PROFILE "Weekly Archive"
```

Actions: `EXPORT_YESTERDAY`, `EXPORT_LAST_DAYS` (+`DAYS` int, optional boolean `INCLUDE_TODAY`, default false, to end the same N days today instead of yesterday), `EXPORT_DATE` (+`DATE` ISO), `EXPORT_RANGE` (+`START_DATE`/`END_DATE`), `GET_LAST_STATUS`, `SET_SCHEDULE_ENABLED` (+required boolean `ENABLED`; result extras `ENABLED`, `CHANGED`; see `android-automation-intents.md`), `GET_HEALTH_SUMMARY` (+optional `DATE` ISO, default today; read-only, returns steps, calories, sleep, heart rate, `HRV_RMSSD_MS`, workout count and `SUMMARY_TEXT` extras; see `../android-automation-intents.md`). Export actions accept optional `PROFILE` (stable ID or trimmed, case-insensitive name); omitting it uses the active profile once profiles exist.

**Privacy:** `GET_HEALTH_SUMMARY` is the only action that returns health values, so it is off by default. Turn it on in Settings › Automation access › *Allow automations to read health summaries*. While it is off, callers get result code 0 with `FAILURE_REASON=HEALTH_SUMMARY_ACCESS_DISABLED` and no values. Once it is on, any app on the device can request the summary. Missing Health Connect permission returns result code 0 with `FAILURE_REASON=ACCESS_DENIED`.

**Background reads:** when Health.md is not open, `GET_HEALTH_SUMMARY` also needs Health Connect's background access. Without it, callers get result code 0 with `FAILURE_REASON=BACKGROUND_PERMISSION_DENIED`. Other read failures also carry a `FAILURE_REASON`; see `../android-automation-intents.md`.

## Tips

- The receiver is exported but has **no intent-filter** — only explicit component addressing works, so no implicit broadcast can trigger exports.
- Automation runs count against the same paywall/free-export accounting as manual exports, and land in history with source `SHORTCUT`.
- Every export is an explicit, user-configured action; the receiver never self-triggers.

## Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| Broadcast does nothing | Implicit send or wrong component | Address the component explicitly with the exact action string |
| Export blocked | Paywall/free limit reached | Check History or unlock |
| Range exports partially | Health Connect rate limits on large ranges | Retry smaller ranges from History |

## Video outline

- **Suggested title:** Trigger Health Exports from Tasker
- **Hook:** "One broadcast, yesterday's health in your vault."
- **Demo flow:** Tasker task → broadcast EXPORT_YESTERDAY → history entry appears.
- **Key screenshot/recording moments:** explicit-intent config, result read-back.
- **CTA / next video:** Scheduled Exports.

## Implementation notes

`AutomationReceiver` resolves the requested profile with `ExportProfileRules`, restores its frozen settings, then dispatches folder profiles through `ExportOrchestrator` + `ProfileFolderAdoptionScope` and API profiles through `APIEndpointExportRunner`. `ExportAwakeCoordinator` owns run duration and `ExportAccountingPolicy` preserves manual-run accounting. History uses `ExportSource.SHORTCUT` and stores the resolved profile plus privacy-safe destination label. Complete action/extras table and security model: [Android automation intents](../android-automation-intents.md) (canonical reference).
