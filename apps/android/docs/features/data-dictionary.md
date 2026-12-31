# Data dictionary

- **Primary output:** `_healthmd_data_dictionary.json`
- **Where:** an automation → **Formats → Packaging → Write data dictionary**
- **Source:** `data/export/HealthDataDictionary.kt`, `domain/registry/DataDictionaryFields.kt` (generated)
- **Tests:** `HealthDataDictionaryTest`, `ScheduledFolderExportDurabilityTest`, `SettingsRepositoryDataDictionaryTest`

## What it does

Writes one JSON file beside the exports that explains every summary field: its key, unit, metric, daily aggregation and how to roll it up by week, month or year. Scripts, Obsidian plugins and AI tools can read it instead of guessing. The name, location and layout are the same as [on iPhone](../../../apple/docs/features/data-dictionary.md).

```text
health/
  _healthmd_data_dictionary.json
  2026-05-12.md
  2026-05-12.json
```

It stays at the root of the health subfolder, outside format and date folders. Folder and Google Drive exports write it once per run, and leave it alone when its content has not changed. Turning it off never deletes an existing file. With [Zip export files](./zip-export.md) on, it goes inside the zip.

## Default

On for new installs and after **Reset export configuration**. Off for anyone who used the app before it existed: an update never adds a file to a vault. Importing an iPhone setup uses the choice in that setup; setups without one (from Android) import with it off.

## What it lists

- Every summary key the automation's schema and format settings can write, whatever metrics are selected. Android-native keys and legacy aliases appear only when those are on.
- `key` is the name written in notes, including renamed fields and camelCase. `canonicalKey` never changes. A field that is turned off keeps its default name.
- `unit` is the unit of the written value, so it follows the automation's unit system: `lbs`, `°F`, `oz`, and `in` or `cm` for height.
- `schemaVersion` is the daily record version Android writes (4, 5, 6 or 7).

Rows are generated from the shared metric registry by `packages/healthmd-core-rust/scripts/generate-registry-adapters.py`.

## Differences from iPhone

- `metricId` and `category` are Android's, there is no `healthKitIdentifier`, and `healthKitAggregation` is always `none`.
- HRV (RMSSD) and walking heart rate name Android's own daily statistic.
- Workout maximum and minimum heart rate and maximum power are `maximum` and `minimum`; Apple's file says `count`.
- Cycle values Android writes as text, such as spotting, are `category_latest` instead of `count`.

## Not written

Daily notes only, raw snapshots, API endpoint and Agent Data gateway exports have no dictionary. Direct CLI exports from Android don't include it yet; iPhone's do. The export preview doesn't list it, as on iPhone.

If the file can't be written, or an automation's own file name would take its place, that day fails instead of being reported as exported.
