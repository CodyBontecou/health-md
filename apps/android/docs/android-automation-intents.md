# Android Automation Intents

Health.md exposes an explicit-only broadcast receiver for Tasker/adb/other automation tools.

## Security model

The receiver is exported but has **no manifest intent-filter**. External callers must address the component explicitly. This prevents implicit broadcasts from triggering health-data exports. It does not authenticate callers: external tools can invoke the exported receiver explicitly.

**Privacy.** `GET_HEALTH_SUMMARY` is the only action that returns health values to the caller, and the receiver cannot tell callers apart, so it is **off by default**.

- **Turn it on:** Health.md › Settings › Automation access › *Allow automations to read health summaries*.
- **While it is off:** callers get result code 0 (`RESULT_CANCELED`) with `FAILURE_REASON=HEALTH_SUMMARY_ACCESS_DISABLED` and no health values. The switch is checked first, before the date is validated or Health Connect is read.
- **Once it is on:** any app on the device can request the summary for any day, not only Tasker or adb. Turn it off again when you no longer need it. Health Connect permission still applies: without it callers get result code 0 with `FAILURE_REASON=ACCESS_DENIED`.

The switch covers only `GET_HEALTH_SUMMARY`; the other actions work as before.

**Reading in the background.** Tasker and adb usually send the broadcast while Health.md is not open. Health Connect then also needs its background access (*Access data in the background*) granted to Health.md. When a summary can't be read, no health values are returned:

| `FAILURE_REASON` | Result code | Meaning |
|---|---|---|
| `BACKGROUND_PERMISSION_DENIED` | 0 | Health.md is in the background without Health Connect background access. |
| `ACCESS_DENIED` | 0 | No Health Connect read permission, or Health Connect refused a required one. Steps permission is required. |
| `DEVICE_LOCKED` | 0 | Access was refused for another reason, usually a locked device. |
| `RATE_LIMITED`, `HEALTH_CONNECT_ERROR`, `UNKNOWN` | 2 | The read failed. With *All connected sources*, this means every source failed. |

Without Health Connect's past-data access, days older than its 30-day window come back as a day with no data, because Health Connect hides them without reporting an error.

Component:

```text
com.healthmd.android/com.healthmd.automation.AutomationReceiver
```

## Actions

| Action | Extras | Behavior |
|---|---|---|
| `com.healthmd.android.action.EXPORT_YESTERDAY` | Optional `com.healthmd.android.extra.PROFILE` ID or name | Exports yesterday. |
| `com.healthmd.android.action.EXPORT_LAST_DAYS` | `com.healthmd.android.extra.DAYS` int; optional boolean `com.healthmd.android.extra.INCLUDE_TODAY`; optional `PROFILE` | Exports the last N complete days ending yesterday; DAYS defaults to 1 and is clamped to 1–365. With `INCLUDE_TODAY` true (default false) the same N days end today, so `DAYS` 1 exports today alone. Today is still incomplete: export it again later for the full day. |
| `com.healthmd.android.action.EXPORT_DATE` | `com.healthmd.android.extra.DATE` ISO date; optional `PROFILE` | Exports one date. Defaults to yesterday if omitted or malformed. |
| `com.healthmd.android.action.EXPORT_RANGE` | `START_DATE`, `END_DATE` ISO dates; optional `PROFILE` | Exports an inclusive date range. |
| `com.healthmd.android.action.GET_LAST_STATUS` | — | Returns latest export-history status when called as an ordered broadcast. |
| `com.healthmd.android.action.GET_HEALTH_SUMMARY` | Optional `com.healthmd.android.extra.DATE` ISO date (default today) | Read-only day summary (ordered broadcast); no files, history entry, or free-quota use. Result extras: `SUMMARY_DATE`, `STEPS` (int), `ACTIVE_CALORIES_KCAL`, `EXERCISE_MINUTES`, `WALKING_RUNNING_DISTANCE_M`, `FLIGHTS_CLIMBED` (int), `SLEEP_HOURS`, `RESTING_HEART_RATE`, `AVERAGE_HEART_RATE`, `HRV_RMSSD_MS` (Health Connect RMSSD, not Apple's SDNN), `WORKOUT_COUNT` (int), `SUMMARY_TEXT` (result data string too). A key is omitted when its value is missing, never 0. Malformed `DATE` returns result code 3; the Settings opt-in being off returns result code 0 with `FAILURE_REASON=HEALTH_SUMMARY_ACCESS_DISABLED`; missing Health Connect permission returns result code 0 (`RESULT_CANCELED`) with `FAILURE_REASON=ACCESS_DENIED`, or `BACKGROUND_PERMISSION_DENIED` when only background access is missing. Other read failures: see [Security model](#security-model). |
| `com.healthmd.android.action.SET_SCHEDULE_ENABLED` | Required boolean `com.healthmd.android.extra.ENABLED`; optional `PROFILE` | Turns a scheduled export on or off (e.g. pause while on vacation), like the in-app switch. With `PROFILE`, changes that profile's scheduled entry; without it, the active profile's entry, or the single legacy schedule when no profiles exist. Ordered-broadcast result code 1 with result extras `ENABLED` (new state) and `CHANGED` (false when it was already in that state). Code 2 and no change when the configuration is locked (Prevent accidental changes), the profile is unknown (`profile_not_found:<ref>`), no schedule is configured (`schedule_not_configured`), enabling needs an upgrade (`upgrade_required`) or a destination (`destination_not_configured`), or the profile needs rebinding. Code 3 when `ENABLED` is missing. Disabling keeps pending recovery. |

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

# Today only, for example from a morning routine
adb shell am broadcast \
  -n com.healthmd.android/com.healthmd.automation.AutomationReceiver \
  -a com.healthmd.android.action.EXPORT_LAST_DAYS \
  --ei com.healthmd.android.extra.DAYS 1 \
  --ez com.healthmd.android.extra.INCLUDE_TODAY true

adb shell am broadcast \
  -n com.healthmd.android/com.healthmd.automation.AutomationReceiver \
  -a com.healthmd.android.action.EXPORT_RANGE \
  --es com.healthmd.android.extra.START_DATE 2026-03-01 \
  --es com.healthmd.android.extra.END_DATE 2026-03-07

# Pause scheduled exports (ordered broadcast; read the result code and extras)
adb shell am broadcast \
  -n com.healthmd.android/com.healthmd.automation.AutomationReceiver \
  -a com.healthmd.android.action.SET_SCHEDULE_ENABLED \
  --ez com.healthmd.android.extra.ENABLED false

# Resume one profile's schedule
adb shell am broadcast \
  -n com.healthmd.android/com.healthmd.automation.AutomationReceiver \
  -a com.healthmd.android.action.SET_SCHEDULE_ENABLED \
  --ez com.healthmd.android.extra.ENABLED true \
  --es com.healthmd.android.extra.PROFILE "Weekly Archive"
```

## Behavior parity

Automation exports use current settings when no profiles exist. Once profiles exist, omitting `PROFILE` uses the active profile; an explicit value resolves first by stable profile ID and then by trimmed, case-insensitive name. An unknown explicit profile or an invalid frozen profile snapshot fails closed without exporting. Folder profiles adopt their saved folder for the run, while API profiles use their saved endpoint. History entries use source `SHORTCUT` and retain the resolved profile name plus a privacy-safe destination label.

The launcher also includes static shortcuts for opening Export, Schedule, and History. Direct export shortcuts can be layered on top of the explicit broadcast API by Android automation tools.
