# Range summary

- **Primary output:** `Rollups/Range/2026-05-12_to_2026-05-18.md` in the health subfolder, one file per selected format
- **Where:** an automation → **Formats → Summaries → Range summaries** and **Range summary only**; **Export now → Range summary only**
- **Source:** `domain/exportengine/RangeSummaryPlanner.kt`, `data/export/ExportOrchestrator.kt` (`withRangeSummary`)
- **Tests:** `RangeSummaryExportTest`, `HostCoreRangeSummaryPlannerTest`, `DailyAggregateRustPlannerInstrumentationTest`, `.argent/e2e/android-range-summary.yaml`

## What it does

A folder export also writes one `healthmd.rollup_summary` file for the range you asked for: totals, averages, minimums and maximums, and how many of the days were read. Daily files don't change.

The shared Rust core writes the same bytes as [on iPhone](../../../apple/docs/features/rollup-summaries.md) for the same daily values: [v9](../../../../packages/contracts/rollup-summary/v9/contract.md), or [v11](../../../../packages/contracts/rollup-summary/v11/contract.md) when sleep belongs to the morning it ends. Values are always in canonical units, whatever units the daily files use. Names changed or fields turned off under **Format → Custom** apply.

The two versions reduce different daily numbers, as on iPhone. v9 uses each day's rounded values (`AppleDailyRounding`) and weighs a workout average by all of that day's workout minutes. v11 uses the exact values and only the seconds of workouts that have the measurement.

- The name always has the first and last day you asked for, even for one day (`D_to_D`), and even when a day has no data.
- A day that was read but is empty counts towards coverage. A day that could not be read doesn't.
- With Format folders on, the file goes to `Rollups/<format>/Range/`. Otherwise the Bases file ends in `-bases`.
- Exporting the same range again replaces the file, whatever **When a file exists** says.
- With [Zip export files](./zip-export.md) on, it goes inside the zip.

**Range summary only** skips daily files, daily notes, individual entries, native detail files and the data dictionary. Existing files are left alone. Turning it on in Export now also turns on Range summaries.

## Default

Both are off for everyone, and unavailable while **Daily notes only** is on. Importing an iPhone setup uses the choices in that setup.

## When a run doesn't finish

A cancelled run writes no summary. When some days fail, the summary covers the days that were read, and retrying exports the whole range again so it isn't replaced by one of fewer days. Scheduled runs with a summary don't use the folder journal, for the same reason as zip exports.

With **When a file exists** set to **Append**, a retry beside daily files must not repeat a day that was already written:

- Only failed and unwritten days are retried or kept pending. The first summary stays as it is, without those days.
- The retry writes a summary of its own days under their own name. If its days have gaps, it covers the last ones without a gap, so it can't take the first summary's file name.
- If only the summary failed, no day is retried. Retry in History writes just the summary, and so does exporting the range with **Range summary only** on. A schedule doesn't write it later.
- To get one summary with the late days in it, export the range again with **Range summary only** on.

Range summary only and zip exports append no days, so they always cover the whole range again.

## Left out

- **HRV:** Android records RMSSD and the summary's key means SDNN.
- **Workout minimum and maximum heart rate and maximum power, in v9 only:** its rules add daily values up. v11 has them.
- **Core sleep hours, in v11 only:** that version keeps Health Connect's Light sleep apart from Apple's Core. v9 counts Light as Core, as the daily files do.
- Metrics only one platform writes, and Android's extra native fields.

If nothing you selected belongs in a summary, no file is written, and a summary-only run reports that.

## Destinations

Export folders only. Google Drive, API endpoint and Agent Data gateway exports keep their daily output and ignore Range summaries; a summary-only run to them is refused. Files requested by the Health.md CLI ignore both settings: the CLI gets the same daily files, daily notes and individual entries as with them off, and no summary. The iPhone's weekly, monthly and yearly roll-ups are not on Android. A range can have at most 10,000 days.
