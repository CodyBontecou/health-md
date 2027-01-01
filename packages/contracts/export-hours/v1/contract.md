# Export hours v1

Status: model, window rules and fixtures only. No app reads or writes the export keys below in a real export yet; #1104 (Apple) and #1105 (Android) wire them up, and #1108 turns the feature on. Issue #1077 holds the design and defaults and wins if this text disagrees with it.

## Shared outcome

An automation may cover only some hours of a day. `ExportHours` is the platform-neutral description of that choice; the window rules turn it, a file date and a time zone into one exact instant range that every producer and consumer agrees on.

## ExportHours

| Field | Meaning |
| --- | --- |
| `start_minute` | Start of the window, minutes after local midnight, `0...1439`. |
| `end_minute` | End of the window, minutes after local midnight, `0...1439`. |
| `dated_by` | `start` or `end`: which day's date names the file. |

- **None means All day.** An automation without hours exports a midnight-to-midnight day exactly as before. `ExportHours` is absent, not a stored "all day" value. Stored automations saved before this field existed load unchanged as All day, and an automation with no hours writes no hours field.
- **Same start and end is a full 24 hours.** `end_minute == start_minute` is a window of one day, not an empty window.
- **An end earlier than the start falls on the next day.** A window therefore crosses midnight when `end_minute <= start_minute`.

## Window rules

Input: `hours`, a file date (`YYYY-MM-DD`) and an IANA time zone. Output: `start` and `end` instants, half-open `[start, end)`.

1. Choose the window's first day. When `dated_by` is `start`, it is the file date. When it is `end`, the file date is the day the window ends: the first day is the file date, or the day before when the window crosses midnight.
2. The last day is the first day, plus one day when the window crosses midnight.
3. `start` is the first day at `start_minute` in the time zone and `end` is the last day at `end_minute`.
4. Wall times resolve in the zone's rules at that date. A local time that does not exist (the spring-forward gap) moves forward by the length of the gap, so `02:30` on a 02:00-to-03:00 gap is `03:30`. A local time that occurs twice (the fall-back overlap) is its first occurrence. Both are the same as `java.time.ZonedDateTime.ofLocal` and Python `zoneinfo` with `fold=0`.
5. The window's length is the real elapsed time between the two instants, so a daylight-saving day is 23 or 25 hours and a Lord Howe change moves it by 30 minutes. It is never assumed to be a multiple of 24 hours.
6. A window is **finished** when the capture time is at or after `end`.

Because the end of one window and the start of the next are the same local time resolved by the same rule, consecutive 24-hour windows neither overlap nor leave a gap, including across both daylight-saving changes.

## Export keys

These keys are written only when the automation has hours. An All day file has none of them, and its bytes are unchanged.

| Key | Type | Meaning |
| --- | --- | --- |
| `hours` | object | `start` and `end` as `HH:MM`, `dated_by`, and the resolved `window_start` and `window_end` instants as RFC 3339 with the capture zone's offset. |
| `hours_complete` | boolean | `true` when the window had finished at capture time; `false` when the file is a partial window that a later run will rewrite. |
| `whole_day_values` | array of strings | Sorted metric ids whose value in the file still covers the whole file-date day, or a whole session, rather than only the window (for example a sleep session that began before the window). Omitted when empty. |

### Schema decision

This is an additive, optional extension of the common public export schema: existing keys keep their names, units and meaning, and a consumer that ignores unknown keys reads a with-hours file as before. The Apple `HealthMdExportSchema.version` and the Android profile identities are **not** changed in this step, because nothing is emitted yet and All day output is byte-identical. The step that first emits the keys (#1104 for Apple, #1105 for Android) must, per the root `AGENTS.md` contract steps: bump `HealthMdExportSchema.version`, run `make -C apps/apple update-export-schema-signature`, update the Android profile and the shared-core, CLI, website and Obsidian-plugin readers it affects (#1108), and record the classification in `product-capabilities.json`. Direct-protocol versions do not change.

## Platform status

Both platforms implement the same model and rules (`ExportHours` in `apps/apple/HealthMd/Shared/Models/ExportHours.swift` and `apps/android/.../domain/model/ExportHours.kt`), stored as an optional field on each automation: Apple `ScheduledExportEntry.hours`, Android `ScheduledProfileEntry.hours`. Stored form: `{"startMinute": n, "endMinute": n, "datedBy": "start"|"end"}`, written only when set.

## Fixtures

`fixtures/windows.json` lists windows (including both US and EU daylight-saving changes, Lord Howe's 30-minute change, a midnight gap in Sao Paulo, and starts or ends inside a gap or overlap), completeness checks and runs of consecutive windows. Apple and Android tests compute every case from the model; `packages/contracts/test_export_hours_fixtures.py` recomputes them from the IANA database independently.
