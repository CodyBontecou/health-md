# Watch API Sync

## Status

- **Docs status:** draft
- **Video priority:** low
- **Primary screen:** Apple Watch → Health.md → API Sync
- **Source files:** `HealthMdWatch/WatchSyncView.swift`, `HealthMdWatch/WatchSyncViewModel.swift`, `HealthMdWatch/WatchSyncCaptureProvider.swift`, `HealthMdWatch/WatchSyncConnectivity.swift`, `Packages/HealthMdWatchSync/`, `HealthMd/iOS/Managers/WatchSyncPhoneSender.swift`
- **Acceptance:** source and host tests only. Physical Watch uploads with the iPhone unavailable (Wi-Fi and cellular) and receiver acceptance have not been run yet; see [Acceptance](#acceptance).

## What it does

**Sync Now** on Apple Watch reads yesterday and today from the Watch's own HealthKit store and POSTs them straight to the API endpoint you set up. The iPhone app does not take part at sync time: it does not need to be open, nearby, or reachable. watchOS sends the request over whatever route the Watch has. That is Wi-Fi or cellular, or the paired iPhone's connection when it happens to be nearby, which is an OS network route, not Health.md on iPhone.

Sync is manual only. There is no background or scheduled Watch upload.

## Scope

Each sync covers **yesterday and today** in the Watch's current time zone. A Watch keeps only recent Health history, and yesterday is the last complete day. Older history, the iPhone's database and anything the iPhone collects that the Watch doesn't hold are not included. Use the iPhone API Endpoint export for those.

| Field in the daily record | Metric | Daily rule (same as iPhone) |
|---|---|---|
| `activity.steps` | Steps | Sum of samples overlapping the day, truncated to an integer |
| `activity.activeCalories` | Active energy, kcal | Sum of samples overlapping the day |
| `activity.exerciseMinutes` | Exercise time, min | Sum of samples overlapping the day |
| `activity.standHours` | Stand hours | Distinct clock hours with a *stood* sample starting in the day; omitted when the day has no stand samples |
| `heart.restingHeartRate` | Resting heart rate, bpm | Most recent sample starting in the day |
| `heart.hrv` | HRV (SDNN), ms | Average of samples overlapping the day |
| `vitals.bloodOxygen*` | Blood oxygen | Average, minimum and maximum of samples overlapping the day, as fractions plus `*Percent` copies |

Not included: sleep (the Watch dashboard's sleep window doesn't follow the iPhone's sleep attribution, so it isn't sent rather than sent with a different meaning), workouts, time-series samples and the HealthKit record archive. A metric with no value on the Watch is omitted, never sent as `0`.

## Setup

Set the endpoint on the Watch, or send it from the iPhone once:

- **On Apple Watch:** Health.md → **API Sync** → **Endpoint**. Enter the URL and an optional token, then tap **Save**.
- **From iPhone:** open Health.md on Apple Watch, then on iPhone open an API endpoint (**New API endpoint** or **Edit API endpoint**) and tap **Send to Apple Watch**. The Watch must be open and reachable. The token is sent once as a WatchConnectivity message and is never queued for later delivery.

URL and token rules match the iPhone: `https://` for internet hosts, with plain `http://` allowed only for local-network hosts. A plain token is sent as `Bearer <token>`, and values that already start with `Bearer ` or `Basic ` are sent as entered. The Watch stores the URL and token together in its own Keychain (this device only, never synced or backed up, unreadable while the Watch is locked).

Grant Health access on the Watch first (dashboard → **Connect Health**). Watch permissions are separate from iPhone permissions.

## Payload

The Watch sends the same envelope as the iPhone [API Endpoint export](./api-endpoint-export.md): `healthmd.api_export` v1 with Summary `healthmd.health_data` v8 daily records, with one difference: `"source": "watchos"`. A receiver that already accepts iPhone uploads accepts Watch uploads without changes, and can use `source` to tell them apart.

- `raw_capture_status` is `not_requested`: Watch records never carry a HealthKit record archive.
- A day with no value for any synced metric isn't sent as a record. It appears in `failed_date_details` with reason `no_health_data`, or `device_locked` / `healthkit_error` when HealthKit couldn't be read.
- If neither day has data, nothing is sent and the Watch says so.
- Receivers should upsert by `records[].date` and keep the newest `exported_at`, as for iPhone snapshots. Watch and iPhone values for the same day can differ when the iPhone has data from other sources, so keep them apart by `source` if both devices sync to one receiver.

`HealthMdTests/Export/WatchSyncRecordParityTests.swift` pins the Watch record against the iPhone `JSONExporter` output for the same values. The package fixture is `Packages/HealthMdWatchSync/Tests/HealthMdWatchSyncTests/Fixtures/watch-api-export-v1.json`.

## Delivery, retries and failures

- Only an HTTP `2xx` answer counts as delivered. Redirects are never followed, and any other status keeps the upload.
- Before sending, the Watch saves the exact request body in its app container (complete file protection, excluded from backup). Uploads that aren't delivered stay under **Not delivered** with **Retry** and **Discard**.
- **Retry** resends the same bytes without reading HealthKit again, and only to the same endpoint and token it was prepared for. If either changed, the Watch refuses to send it anywhere else; discard it to continue.
- **Sync Now** with an undelivered upload pending replaces it only when the new sync resends every pending day to the same endpoint. Otherwise the Watch asks you to retry or discard first.
- Offline, timed-out, rejected and cancelled uploads are reported as such and never shown as success. Nothing is sent when the request couldn't be saved for retry.

## Installation versus networking

The Watch app is still installed as a companion of the iPhone app (`WKRunsIndependentlyOfCompanionApp` is `false`). That only concerns installation and setup. Sync-time networking uses the Watch's own `URLSession`, and the Watch app makes no request to the iPhone app when it syncs.

## Acceptance

Still to do on hardware, recorded in issue #171:

- Sync Now on a physical Watch with the iPhone off or out of range, over Wi-Fi, and over cellular on a cellular Watch (N/A otherwise).
- Offline, rejection (for example HTTP 401/500), interruption and relaunch, then Retry sending the identical frozen request to the same endpoint.
- Receiver-side commit and de-duplication of a resent day, with no health values, tokens or endpoint identifiers in shared evidence.
- Locked Watch (Keychain and pending file unreadable), VoiceOver and Dynamic Type on the Sync and Endpoint screens.
- Send to Apple Watch from iPhone with the Watch app open, closed and locked.

## Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| Sync Now is disabled | No endpoint saved | Set one up on the Watch or send it from iPhone |
| "Nothing to send" | No Watch data for the synced metrics, or Health access not granted on the Watch | Connect Health on the Watch; check Health › Sharing › Apps on iPhone |
| "No network connection" | The Watch has no usable route | Join Wi-Fi or use cellular, then Retry |
| "The endpoint answered HTTP 401" | Token missing or wrong | Fix the token. A changed token blocks the old upload: Discard it, then Sync Now |
| "The endpoint or token changed…" | Settings changed after the upload was prepared | Discard, then Sync Now |
| Send to Apple Watch says to open Health.md | Watch app not in the foreground or out of range | Open Health.md on the Watch and try again |
