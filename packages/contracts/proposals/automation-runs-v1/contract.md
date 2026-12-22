# Automation runs v1 (proposal)

## Status

Proposal for the myself.md Cloud launch (branch `cloud`). Apple implements it first for the
myself.md destination; Android implements the same model for its automation detail screen.
No other consumer exists.

[`reference.py`](reference.py) states the rules as code (standard library only).
[`vectors/automation-runs-v1.json`](vectors/automation-runs-v1.json) holds synthetic cases.
[`test_reference.py`](test_reference.py) checks the reference against every vector and is run by
`scripts/ci/contracts.sh`. Native implementations must reproduce every vector. If a vector and
this text disagree, fix both.

This proposal changes no export file, ingest wire format, schema version or shared-core version.

## Outcome

Each automation's detail screen shows **Recent runs**: one row per run, newest first, saying what
was sent or what went wrong and how to fix it. For the myself.md destination the failures a
person can fix are **Signed out** (sign in again), **Storage full** (manage storage on
myself.md) and, for a child account, **Waiting for a parent or guardian** (the guardian approves
on myself.md). Today Apple only has a 14-dot strip on the Automations card and a single "Last run"
row; Android has an app-wide History screen. Both move to this per-automation list.

## Record: `healthmd.automation_run` v1

A run record is health-free display history. It never contains health values, metric names,
file names, paths, URLs, account emails, tokens or server messages.

| Field | Type | Meaning |
| --- | --- | --- |
| `schema` | `"healthmd.automation_run"` | |
| `schema_version` | `1` | |
| `run_id` | string, 1–64 chars `[A-Za-z0-9._:-]` | Opaque, made by the app when the run starts. Stable across retries of the same run. |
| `automation_id` | string, same charset | The automation's stable id (Apple export profile UUID, Android profile id). Never its name. |
| `trigger` | `scheduled` \| `manual` \| `automation_app` | What started the run. `automation_app` is an automation tool (iOS Shortcuts, Android broadcast intents from Tasker or MacroDroid). A catch-up of a missed schedule is `scheduled`. |
| `destination` | `myself_md` \| `agent_data_gateway` \| `local_folder` \| `connected_mac` \| `api_endpoint` \| `google_drive` | Destination at run time. |
| `finished_at` | RFC 3339 UTC, whole seconds, `Z` | When the run (or its latest retry) ended. |
| `outcome` | see below | Derived, never set independently. |
| `fix` | see below | Derived from `outcome`. |
| `sent_day_count` | integer ≥ 0 | Owner dates fully sent. |
| `first_sent_date`, `last_sent_date` | `YYYY-MM-DD` or `null` | Range of sent owner dates; both null when `sent_day_count` is 0. |
| `unsent_dates` | sorted unique `YYYY-MM-DD`, at most 31 | The earliest unsent owner dates of this run. |
| `unsent_day_count` | integer ≥ `len(unsent_dates)` | All unsent owner dates, including those past the 31 listed. |
| `metric_count` | integer ≥ 0 | Number of metrics the automation selected (a setting, not a value). |

Unknown fields are ignored when reading so later minor additions don't break older apps. A
record that fails any rule above is dropped on read, never shown.

## Outcome and fix

The app records one result per owner date it tried to send. An owner date is **sent** only when
every artifact for that date was accepted (a receipt of `accepted`, including an already-seen
duplicate). Per artifact result values:

| Result | Source |
| --- | --- |
| `accepted` | v1 receipt `accepted` |
| `unauthorized` | HTTP 401 transport error (cloud-sharing-v1) |
| `consent_required` | HTTP 403 transport error with `error: consent_required` (myself.md app API: a child whose guardian hasn't given verified consent) |
| `quota_exceeded` | any other HTTP 403 transport error (cloud-sharing-v1) |
| `rejected` | v1 fix-and-reupload receipt (`truncated`, `checksum_invalid`, `manifest_incomplete`) |
| `failed` | transport failures after bounded retries, `transient` through every retry, invalid receipt, write error on a file destination |
| `not_attempted` | the run stopped before this artifact |

After `unauthorized`, `consent_required` or `quota_exceeded` the app stops the run: every remaining artifact is
`not_attempted`. It does not retry automatically.

`outcome`, first rule that matches:

1. no owner dates at all → `nothing_to_send`
2. any `unauthorized` → `signed_out`
3. any `consent_required` → `consent_required`
4. any `quota_exceeded` → `storage_full`
5. every date sent → `sent`
6. at least one date sent → `partial`
7. otherwise → `failed`

`fix`: `signed_out` → `sign_in`; `storage_full` → `manage_storage`; `consent_required` → `ask_guardian`; `partial` and `failed` →
`retry`; `sent` and `nothing_to_send` → `none`.

`signed_out`, `consent_required` and `storage_full` occur only for `myself_md`. Other destinations map their existing
results onto `accepted`/`failed`/`not_attempted`.

## Unsent dates are sent later

The record is display history, not a work queue. Each platform keeps unsent owner dates in its
existing pending/catch-up store, and the next run of the same automation after the fix (sign-in,
freed storage, a guardian's approval, or plain retry) sends them first. Row copy may promise this ("They send on the next
run after you sign in.") only because both platforms do it.

## Store

- Records are kept per `automation_id`, at most **20**, ordered by `finished_at` descending, then
  `run_id` descending. Older records drop off.
- Writing a record whose `run_id` already exists for that automation **replaces** it in place
  (a WorkManager or BGTask retry of one run updates its row; it does not add a second one). The
  replaced record's position follows its new `finished_at`.
- Deleting an automation deletes its records. Changing the destination (including Stop sending
  to myself.md) keeps them: the rows record what happened.
- The store is local to the device and is not uploaded, synced or exported.

## Row copy (English reference)

Titles come from `outcome` and counts; native strings are localized from these.

| Outcome | Title |
| --- | --- |
| `sent` | `Sent 1 day` / `Sent N days` |
| `partial` | `Sent N of M days` (M = sent + unsent) |
| `storage_full` | `Storage full` |
| `signed_out` | `Signed out of myself.md` |
| `consent_required` | `Waiting for a parent or guardian` |
| `failed` | `Didn't send` |
| `nothing_to_send` | `Nothing new to send` |

Fix actions: `sign_in` → **Sign in**; `manage_storage` → **Manage storage on myself.md** (opens
the web page, never an in-app purchase); `ask_guardian` → **How a parent approves** (opens
myself.md's family page, the transport error's `fix_url`, `/cloud/family`); `retry` → **Run now**.

## Not in this proposal

Storage numbers shown in the Storage full row (they come from the myself.md account status at
display time), the app-wide export history on either platform (unchanged), and sync of run
history between devices.
