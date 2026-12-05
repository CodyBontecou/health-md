---
title: Feature Overview by Platform
description: Compare Health.md features on iPhone, iPad, Mac, Android, Wear OS, and the CLI. Review shared features and platform differences.
---

<div class="docs-hero">
  <p class="docs-eyebrow">Platform overview</p>
  <p>What Health.md does on iPhone, iPad, Mac, Android, Wear OS, and the CLI, shared wherever the platforms allow, honest where they differ.</p>
  <div class="docs-actions">
    <a class="docs-button" href="https://apps.apple.com/us/app/health-md/id6757763969" target="_blank" rel="noopener">iPhone & Mac</a>
    <a class="docs-button-secondary" href="https://play.google.com/store/apps/details?id=com.healthmd.android" target="_blank" rel="noopener">Android</a>
  </div>
</div>

**Wear OS entries are planned capabilities, not features in the current Google Play release.**

Legend: ✓ available · ◐ available with platform differences named in the row · △ planned or in QA · ? availability not claimed ·, not available on that platform.

The CLI is not a separate health-data platform column. CLI capabilities appear in the automation rows. They retain the semantics of their iPhone or Android source.

## Setup and permissions

| Capability | iPhone / iPad | Mac | Android | Wear OS |
|---|---|---|---|---|
| Health-data permissions (choose exactly what to read) | ✓ Apple Health types | ◐ reads through paired iPhone / Mac destination | ✓ Health Connect categories | — |
| Choose export destination | ✓ Obsidian vault, iCloud Drive, Files | ✓ local folders | ✓ any Android folder provider (Drive, OneDrive, Syncthing, Obsidian Sync…) | — |
| Onboarding with sample preview | ✓ | ✓ | ✓ | — |
| Share My Setup (move preferences between devices) | △ in QA | △ in QA | △ in QA | — |

## Reading and exporting

| Capability | iPhone / iPad | Mac | Android | Wear OS |
|---|---|---|---|---|
| Daily exports to Markdown, Obsidian Bases, JSON, CSV | ✓ | ✓ (files arrive from iPhone) | ✓ | — |
| 225+ Apple Health metrics / 106 Health Connect metrics | ✓ | ✓ | ✓ | — |
| Preview before writing | ✓ | ✓ | ✓ | — |
| Saved export profiles with independent settings | ✓ manage on iPhone; ? iPad management not claimed | ? management not claimed | ✓ manage on Android | — |
| Weekly / monthly / yearly roll-up summaries | ✓ | ✓ | △ planned; requires a separately reviewed Android schema profile (current v4/v5 remain unchanged) | — |
| Export history and retry | ✓ | ✓ | ✓ | — |
| Stop or cancel the active run without disabling its schedule | ✓ completed dates preserved; unresolved dates retryable | ✓ | ✓ completed dates preserved; unresolved dates retryable | — |
| One-run ZIP archive | ✓ | ✓ | — | — |
| Summary Data Detail | ✓ | ✓ | ✓ | — |
| Detailed Time-Series for selected metrics | ✓ | ✓ | ✓ | — |
| Lossless Health Records canonical source archive | ✓ `healthmd.healthkit_records` | ✓ | — Apple-only; see Raw snapshots instead | — |
| Raw API snapshot export (immutable JSON/NDJSON) | — | — | ✓ Health Connect + Fitbit, Oura, WHOOP, Withings | — |

## Advanced data

| Capability | iPhone / iPad | Mac | Android | Wear OS |
|---|---|---|---|---|
| Individual entry tracking (workouts, sleep stages, vitals) | ✓ | ✓ | ✓ | — |
| Workout details with full graphs and routes where offered | ✓ | ✓ | ✓ | — |
| Mood / State of Mind export | ✓ | ✓ | — (no Health Connect equivalent) | — |
| Medication dose events | ✓ | ✓ | — (no Health Connect equivalent) | — |
| Blood pressure, glucose, oxygen, temperature readings | ✓ | ✓ | ✓ | — |
| Third-party provider data | ◐ WHOOP section in export (beta) | ◐ | ✓ provider-native raw snapshots | — |

Some data is deliberately **not treated as equivalent** across platforms. Heart-rate variability is SDNN on Apple and RMSSD on Android and WHOOP. Health.md keeps them as distinct metrics. Apple Watch wrist temperature and Health Connect skin temperature are also separate metrics.

## Automate and integrate

| Capability | iPhone / iPad | Mac | Android | Wear OS |
|---|---|---|---|---|
| Scheduled recurring exports | ✓ notifications + APNs fallback | ✓ | ✓ WorkManager (+ optional exact alarm), boot recovery | — |
| System automation | ✓ Shortcuts / Siri / App Intents | — | ✓ Tasker, adb, explicit broadcast intents | — |
| Send exports to your own HTTP(S) API endpoint | ✓ | — | ✓ with encrypted header storage | — |
| Standalone CLI (`healthmd`) pairing | ✓ foreground direct service | ✓ bundled + standalone | ✓ 20-digit code pairing | — |
| Direct CLI request wake | ✓ bounded wait + opt-in APNs | ✓ CLI initiator | ◐ bounded wait; FCM planned | — |
| MCP server for AI agents | ◐ bundled through Mac; typed portable direct MCP is iPhone-only | ✓ bundled `healthmd-mcp` | — typed direct MCP unsupported | — |

## Devices and glanceable surfaces

| Capability | iPhone / iPad | Mac | Android | Wear OS |
|---|---|---|---|---|
| Home-screen widgets | ✓ summary, activity rings, heart range, sleep | — | ✓ summary, activity, heart range, sleep (steps replaces stand hours) | — |
| Live Activity export progress | ✓ | — | — | — |
| Watch surfaces | ✓ watch app + 10 complications | — | — | △ planned for 1.10.0 |
| Mac as export destination (encrypted local transfer) | ✓ iPhone sends | ✓ receives | — | — |

## Purchase and privacy

| Capability | iPhone / iPad | Mac | Android | Wear OS |
|---|---|---|---|---|
| Free trial | ✓ 7 days for eligible subscribers | — | ✓ 7 days for eligible subscribers | — |
| Access | ✓ weekly, yearly or Lifetime (individual / family) | ✓ included, no billing | ✓ weekly, yearly or Lifetime (individual); F-Droid included | — |
| Local-first privacy | ✓ no cloud copy by default | ✓ | ✓ | △ planned |
| Clinician report (one PDF for appointments) | ✓ | — | ✓ | — |

Core exports and direct device queries do not create a Health.md server copy by default. The separate, optional single-owner Health.md Cloud pilot retains only API exports intentionally uploaded to it, with no public signup and no automatic device sync. See the [privacy policy](/privacy-policy.html) for retention, deletion, quota, and unbacked storage risks.

Health data can exist in destinations you choose, encrypted local context, and bounded private transfer state. Every folder, Mac, API endpoint, or CLI destination is configured explicitly. Profiles and schedules stay local to the device where they were created. See [Export profiles](/docs/export-profiles/), the [Android guide](/docs/android/), and the [iPhone export guide](/docs/export/) for each platform's workflow.
