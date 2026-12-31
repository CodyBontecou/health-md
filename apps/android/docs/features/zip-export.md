# Zip export

- **Primary output:** `Health.md Export 2026-05-12.zip`, or `Health.md Export 2026-05-12_to_2026-05-18.zip` for a range
- **Where:** an automation → **Formats → Packaging → Zip export files**
- **Source:** `data/storage/ExportArchiveBuilder.kt`, `data/export/ExportOrchestrator.kt` (`exportArchive`), `data/storage/FileExportManager.kt` (`publishFile`)
- **Tests:** `ZipExportTest`, `.argent/e2e/android-zip-export.yaml`, `.argent/e2e/android-zip-export-real-folder.yaml`

## What it does

A folder export writes one zip in the health subfolder instead of loose files. Unzipping it gives the files the same run would have written loose, with the same names and bytes, as [on iPhone](../../../apple/docs/features/multi-format-export.md). Paths inside are relative to the health subfolder, and include individual entries, route sidecars, native detail files and the [data dictionary](./data-dictionary.md).

Daily notes are never archived. They are still updated in place.

The file name uses the first and last day you asked for, even when a day has no data. Files in the zip are always new, so **When a file exists** doesn't apply to them: exporting the same range again replaces the zip.

## Default

Off for everyone. It is unavailable while **Daily notes only** is on. Importing an iPhone setup uses the choice in that setup.

## When a run doesn't finish

The zip is built in the app's cache and copied to the export folder only when it is complete, so a cancelled or failed run leaves an earlier zip as it was. Daily notes already updated stay updated.

- A cancelled run counts no day as exported.
- A day without data, or one that fails, is left out and reported. Retrying exports the whole range again, because the new zip replaces the old one.
- Two files with the same name, or a path that leaves the folder, fail that day.
- When no day has data, no zip is written.

## Not zipped

Google Drive, API endpoint, Agent Data gateway, direct CLI and raw snapshot exports ignore the setting.
