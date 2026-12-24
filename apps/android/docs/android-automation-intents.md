# Android Automation Intents

Health.md exposes an explicit-only broadcast receiver for Tasker/adb/other automation tools.

## Security model

The receiver is exported but has **no manifest intent-filter**. External callers must address the component explicitly. This prevents implicit broadcasts from triggering health-data exports. It does not authenticate callers: external tools can invoke the exported receiver explicitly.

**Privacy.** The export actions return no health values, so they have no opt-in. `GET_HEALTH_SUMMARY` does, and the receiver cannot tell callers apart, so any app that can message it explicitly could otherwise read a day's steps, sleep and heart rate. It is therefore **off by default**: turn on Settings › Advanced › *Allow automations to read health summaries* for Tasker or adb to use it. While it is off the action returns `RESULT_CANCELED` (0) with `FAILURE_REASON=HEALTH_SUMMARY_ACCESS_DISABLED` and no values, without reading Health Connect. With it on, a missing Health Connect permission still returns `RESULT_CANCELED` with `FAILURE_REASON=ACCESS_DENIED`. Turn it off again when you no longer need it.

Component:

```text
com.healthmd.android/com.healthmd.automation.AutomationReceiver
```

## Actions

| Action | Extras | Behavior |
|---|---|---|
| `com.healthmd.android.action.EXPORT_YESTERDAY` | Optional `com.healthmd.android.extra.PROFILE` ID or name | Exports yesterday. |
| `com.healthmd.android.action.EXPORT_LAST_DAYS` | `com.healthmd.android.extra.DAYS` int; optional `PROFILE` | Exports the last N complete days ending yesterday; DAYS defaults to 1 and is clamped to 1–365. |
| `com.healthmd.android.action.EXPORT_DATE` | `com.healthmd.android.extra.DATE` ISO date; optional `PROFILE` | Exports one date. Defaults to yesterday if omitted or malformed. |
| `com.healthmd.android.action.EXPORT_RANGE` | `START_DATE`, `END_DATE` ISO dates; optional `PROFILE` | Exports an inclusive date range. |
| `com.healthmd.android.action.GET_LAST_STATUS` | — | Returns latest export-history status when called as an ordered broadcast. |
| `com.healthmd.android.action.GET_HEALTH_SUMMARY` | Optional `com.healthmd.android.extra.DATE` ISO date (default today) | Read-only day summary (ordered broadcast); no files, history entry, or free-quota use. Result extras: `SUMMARY_DATE`, `STEPS` (int), `ACTIVE_CALORIES_KCAL`, `EXERCISE_MINUTES`, `WALKING_RUNNING_DISTANCE_M`, `FLIGHTS_CLIMBED` (int), `SLEEP_HOURS`, `RESTING_HEART_RATE`, `AVERAGE_HEART_RATE`, `HRV_RMSSD_MS` (Health Connect RMSSD, not Apple's SDNN), `WORKOUT_COUNT` (int), `SUMMARY_TEXT` (result data string too). A key is omitted when its value is missing, never 0. Malformed `DATE` returns result code 3; the Settings opt-in being off returns result code 0 with `FAILURE_REASON=HEALTH_SUMMARY_ACCESS_DISABLED`; missing Health Connect permission returns result code 0 (`RESULT_CANCELED`) with `FAILURE_REASON=ACCESS_DENIED`. |

## Examples

Read a day's summary (`am broadcast` is ordered, so the result code and extras print):

```bash
adb shell am broadcast \
  -n com.healthmd.android/com.healthmd.automation.AutomationReceiver \
  -a com.healthmd.android.action.GET_HEALTH_SUMMARY \
  --es com.healthmd.android.extra.DATE 2026-12-21
```

```bash
adb shell am broadcast \
  -n com.healthmd.android/com.healthmd.automation.AutomationReceiver \
  -a com.healthmd.android.action.EXPORT_YESTERDAY

adb shell am broadcast \
  -n com.healthmd.android/com.healthmd.automation.AutomationReceiver \
  -a com.healthmd.android.action.EXPORT_LAST_DAYS \
  --ei com.healthmd.android.extra.DAYS 7 \
  --es com.healthmd.android.extra.PROFILE "Weekly Archive"

adb shell am broadcast \
  -n com.healthmd.android/com.healthmd.automation.AutomationReceiver \
  -a com.healthmd.android.action.EXPORT_RANGE \
  --es com.healthmd.android.extra.START_DATE 2026-03-01 \
  --es com.healthmd.android.extra.END_DATE 2026-03-07
```

## Behavior parity

Automation exports use current settings when no profiles exist. Once profiles exist, omitting `PROFILE` uses the active profile; an explicit value resolves first by stable profile ID and then by trimmed, case-insensitive name. An unknown explicit profile or an invalid frozen profile snapshot fails closed without exporting. Folder profiles adopt their saved folder for the run, while API profiles use their saved endpoint. History entries use source `SHORTCUT` and retain the resolved profile name plus a privacy-safe destination label.

The launcher also includes static shortcuts for opening Export, Schedule, and History. Direct export shortcuts can be layered on top of the explicit broadcast API by Android automation tools.
