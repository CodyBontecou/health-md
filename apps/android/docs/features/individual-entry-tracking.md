# Individual Entry Tracking

## Status

- **Docs status:** draft
- **Video priority:** high
- **Primary screen:** Settings → Individual Entry Tracking
- **Source files:** `app/src/main/java/com/healthmd/data/export/IndividualEntryExporter.kt`, `app/src/main/java/com/healthmd/presentation/settings/IndividualTrackingScreen.kt`, `app/src/main/java/com/healthmd/domain/model/IndividualTrackingSettings.kt`

## What it does

Alongside daily summary files, Individual Entry Tracking writes one timestamped Markdown file per discrete health record — a workout, a sleep stage, a blood-pressure reading — so single events become linkable, searchable notes in your vault instead of rows inside a daily aggregate.

## Who it is for

- Obsidian users who link individual workouts or vitals readings to daily notes or journal entries
- People reconstructing graphs later: each entry file keeps the exact event time
- Not for compact archiving — daily summaries plus JSON/CSV stay denser than one file per reading

## Where to find it

1. Open Health.md → **Settings**.
2. Tap **Individual Entry Tracking** ("Export individual timestamped health entries as separate files").
3. Enable **Enable Individual Tracking**, then choose which metrics track individually.

## Prerequisites

- Health Connect permission for the categories you track
- A folder destination selected through the Android folder picker
- Export format Markdown enabled (entries render as Markdown)

## Setup

1. Enable the global toggle.
2. Pick metrics per category with **Suggested** / **All** / **None** quick actions, or search.
3. Set the **Entries Folder Name** (default `entries`).
4. Set the **Filename Template** (default `{date}_{time}_{metric}`, the same as iPhone; tokens: `{date}` as `yyyy_MM_dd`, `{time}` as `HHmm`, `{metric}` as the metric id, `{category}` as the lowercased category with spaces as underscores). Installs that already had individual-tracking settings keep the earlier Android naming (`{metric}-{date}-{time}` with `yyyy-MM-dd`, `HH-mm` and a readable metric name) through a stored flag set once on upgrade, so no file is renamed.
5. Optionally toggle **Organize by Category** ("Group entries into category subfolders") and set per-metric custom folders.

Category folders and the `type` property use iPhone's names: the lowercased category with spaces as underscores, such as `body_measurements` and `reproductive_health`. Installs that already existed when this changed keep `body` and `reproductive` for both, through a second stored flag (`iphoneCategoryNames`), so an upgrade never splits a category into two folders. **Reset to Defaults** and Shared Setup imports keep the names the install already uses. A custom folder always replaces the category folder; `type` stays the category name.

Workout notes are the exception: they have `type: workout`, like iPhone, on every install, while their folder stays `workouts`. Versions before 3.5.12 wrote `type: workouts`. Existing notes are not migrated (they change only if their day is exported again), so a query over older notes should match both values. Planned-workout notes, which iPhone doesn't have, keep `type: workouts`.

## Example output

```text
vault/
├── Health/
│   └── 2026-02-05.md
└── entries/
    ├── workouts/2026_02_05_0700_workouts.md
    ├── sleep/2026_02_05_2230_sleep_rem.md
    └── vitals/2026_02_05_0900_blood_pressure_systolic.md
```

Workout entries carry duration, type, calories, distance, elevation, heart-rate and speed stats, cadence/power when present, lap/split/segment counts, route status, and title/notes metadata.

### Route sidecars

When Health Connect returns a GPS route for a workout, the note keeps `route_points` and gains `route_file: "<note-filename>.route.json"` right after it, and the exporter writes that JSON file next to the note (schema `healthmd.workout_route`, version 1; same bytes as iPhone: sorted keys, no whitespace, `timestamp` in UTC `Z`). Each point carries `latitude`, `longitude` and, when Health Connect supplies them, `altitude` and `horizontalAccuracyMeters`; `speedMps` and `courseDegrees` are absent because Health Connect routes have none. Route-less and consent-required workouts write no sidecar and no `route_file`. Export previews omit `route_file` and the sidecar. The sidecar is always overwritten, regardless of the write mode.

## Tips

- Names, category folders and `type` values are pinned to iPhone by `packages/contracts/individual-entry-filenames/path-matrix.json`, which both apps test.
- Files that would collide get a numeric suffix (`-2`, `-3`), so two same-minute readings never overwrite each other. This is the one naming difference left from iPhone: iPhone resolves a same-minute collision by appending the reading's seconds/milliseconds (`collisionResolvedFileURL`), and Android deliberately keeps its numeric suffix.
- Keep per-metric tracking narrow — every reading becomes a file, so a continuous heart-rate source can generate many entries.
- Suggested set is a good start: it tracks the commonly linked records without firehosing.

## Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| No entry files appear | Global toggle off, or the metric not enabled for individual tracking | Enable the toggle and the specific metric |
| Entry in the wrong folder | Custom folder or Organize by Category settings | Check entries folder, template, and category toggles |
| Workout missing heart-rate details | Health Connect source did not include those samples | Entries only carry data the record actually provides |

## Video outline

- **Suggested title:** One Note Per Workout, Reading, and Sleep Stage
- **Hook:** "Your blood-pressure readings deserve their own pages."
- **Demo flow:** enable tracking → configure folder + template → export a day → open the generated entries.
- **Key screenshot/recording moments:** quick actions, filename-template tokens, vault tree.
- **CTA / next video:** Daily note injection.

## Implementation notes

`IndividualEntryExporter.exportEntries` filters by `settings.shouldTrackIndividually(metricId)` per family: workouts, planned workouts, menstruation periods, sleep stages, steps, heart rate, HRV, vital samples, mindfulness, and latest weight. `relativePathFor` composes `entriesFolder/category/template` and dedupes with a counter. Rendering applies `FormatCustomization` (renamed fields, casing) the same way daily exports do, so custom frontmatter names stay consistent. Same-file collisions are counted, never merged. Coverage of Android-only records (planned workouts, menstruation periods) is deliberate; Apple pages document their own set.
