# Health.md Cloud sharing v1 (proposal)

## Status

Proposal, not a canonical manifest entry. No Health.md app, CLI or hosted service implements it
yet. The cloud (Health.md Cloud for Health.md, served by the myself.md backend) stores each person's data from Health.md, Whereday and screentime.md
and lets them share it with any other person or with their whole family. Its hosted
implementation is planned in the myself.md backend. This proposal defines the rules that
implementation must follow and the vectors it must pass.

[`reference.py`](reference.py) states the rules as executable code (standard library only).
[`vectors/cloud-sharing-v1.json`](vectors/cloud-sharing-v1.json) holds language-neutral cases built
from synthetic accounts and records. [`test_reference.py`](test_reference.py) checks the
reference model against every vector and runs seeded randomized isolation checks. CI runs it in
`scripts/ci/contracts.sh`. A hosted implementation must reproduce every vector exactly. If a
vector and this text disagree, treat that as a bug to fix in both, not as a choice.

Agent Data v1 is unchanged. Its query, response and ingest manifest schemas are reused as they
are. A share's grant has the Agent Data v1 grant's fields and rules with one difference: its
explicit `metric_ids` have no count limit, so a share can name every metric. A share grant is
judged only by the store; it is never sent to a phone or CLI as an Agent Data grant.

## Naming

Health.md Cloud is the public name of the cloud that Health.md people use (owner decision,
2026-12-25), at `https://cloud.healthmd.app`. The myself.md backend serves it, and also serves
Whereday and screentime.md under the myself.md name; one account works on both hosts. Wire and
backend ids are not renamed, because people never see them and stored connections depend on
them: OAuth realm `myselfmd`, scope `myselfmd.connect`, client `healthmd-phone`, redirect
`healthmd://myself-md/oauth`, header `Myselfmd-Upload`, and the `myself_md` destination value in
automation-runs-v1. "The store" and "the backend" below mean that shared myself.md service.

## Accounts and families

- Every person has their own account. A family is a group of accounts; there is no shared login.
- An account belongs to at most one family. Leaving or being removed sets its family to none.
- An account below the age of digital consent for its country has a guardian. The flag
  `consent_age_reached` and the guardian come from the family directory, never from a request.

## Data share

`healthmd.data_share` v1 ([schema](data-share.schema.json)) is a read share from one `owner`
to an `audience`:

| Field | Meaning |
| --- | --- |
| `share_id`, `owner` | Opaque ids |
| `audience` | `{"type":"person","account":…}`, one other account in any family or none; or `{"type":"family","family_id":…}`, every current member of the owner's family |
| `revision` | Starts at 1; increases on every change |
| `expires_at` | `null`, or the instant the share stops working |
| `grant` | A `healthmd.agent_data_grant` v1 without a limit on the number of `metric_ids` |
| `sensitive_classes` | Sensitive classes the owner opts in to (see below) |

At most one share exists for each owner and audience. A changed share replaces the previous
revision. A store holding two shares for one owner and audience is invalid and must fail closed.

A share **covers** a viewer only while all of these hold:

1. `expires_at` is null or later than the read time (the expiry instant itself is excluded);
2. for a person share, the viewer is the named account, and if the viewer is below the age of
   digital consent, owner and viewer are in the same family (minors receive data only from
   their own family);
3. for a family share, owner and viewer are both current members of that family. Leaving the
   family ends every family share at once; person shares stay until the owner revokes them.

## Who sees what

A viewer reading an owner's store sees the owner's records, limited by the share, limited by the
viewer's own request:

- **Own data:** an owner sees every record in their own store that matches the request.
- **Someone else's data:** a record is visible if the request matches it and **at least one**
  share covering the viewer allows it: its grant allows the record (Agent Data v1 rules: every
  attributed metric, source, owner date, instant overlap, detail level) and its sensitivity
  rule allows it. Shares add up; each share is judged on its own, never combined field by field.
- **No covering share:** nothing. The response looks the same as an empty store.
- A share from A never opens B's store to anyone, and a person share never reaches anyone but
  the named account.
- Rules are checked on every read, cursors included. Revoking a share stops the next read.

### Sensitivity

Each record carries the sensitivity classes of its metrics, resolved by the store from the
metric registry: `reproductive_health`, `mental_health`, `symptoms`, `clinical`, `medications`,
`location`. A record with no registry classification is **unclassified**.

- A classified record is visible only if every class it carries is in the share's
  `sensitive_classes`. An empty class set means the record isn't sensitive.
- An unclassified record is visible only under a grant with explicit `metric_ids`, which means
  the owner named it. It never comes along with `all_available`.

### Whole artifacts

Exact artifact download keeps the Agent Data v1 bulk rule (`bulk_download: true`, every
selection `all_available`, both detail levels) and adds one rule: an artifact is downloadable
only if every record in it passes the sensitivity rule. One covering share must allow the whole
artifact on its own; bulk access is never assembled from several shares. An artifact that holds
any hidden record stays owner-only.

## Insights that combine people

A stored finding lists its inputs: one entry per owner, each with the record ids it used. A
viewer sees the finding only if they can read **every** cited record at that moment. If a cited
record has been deleted, the finding is hidden from everyone until it is recomputed.

## Who may change shares and data

Only a signed-in person may manage. Agents (the person's own assistant, in-app or scheduled) and
upload credentials never may.

| Owner | Widen or create a share | Narrow or revoke a share | Delete data |
| --- | --- | --- | --- |
| Reached the age of digital consent | Owner | Owner | Owner |
| Below it | Guardian | Owner or guardian | Owner or guardian |

| Credential | Allowed operations |
| --- | --- |
| Person session | `read`, `manage` |
| Agent (OAuth MCP or hosted agent) | `read` |
| Upload credential | `ingest` |

Under the owner's decision of 2026-12-21, anything shared with a person is also readable by that
person's own agents. The sharing screen must say so before a share is saved.

## Signed-in ingestion

The phone keeps the Agent Data v1 ingest wire format unchanged: manifest line, artifact bytes,
`POST {base}/v1/ingest`, the four receipt codes and promotion rules. The only addition is
authentication:

- The request carries `Authorization: Bearer <upload credential>`. The server stores only the
  credential's hash, bound to one account, one app (`health_md`, `whereday` or
  `screentime_md`), one device and one export profile. A credential uploads only its own
  app's artifact kinds; any other is `unauthorized`.
- The artifact's owner is the credential's account. The manifest carries no identity, and an
  unknown manifest field is still `manifest_incomplete`.
- Before v1 receipt classification, the server answers with one of two health-free transport
  errors, neither of which is a receipt:
  - `unauthorized` (HTTP 401): missing, unknown or revoked credential, another app's artifact,
    disconnected device, or more than 30 days since last use. The phone signs in again; it does not retry automatically.
  - `quota_exceeded` (HTTP 403): accepting the artifact would exceed the account's storage.
    Exactly filling the quota is allowed.
- An upload credential cannot read records, change shares or call agent tools.

## Deletion

Deletion is a separate operation. Local Agent Data v1 readers stay append-only.

| Selection | Removes |
| --- | --- |
| `{"type":"all"}` | Every record and artifact of the owner |
| `{"type":"dates","start_date","end_date"}` | Records whose owner date is in the inclusive range |
| `{"type":"metrics","metric_ids"}` | Every record attributed to any listed metric, even if it also carries others |

After deletion, the index stops returning the removed records at once, and findings that cite
them are hidden. Physically erasing stored objects and destroying keys is a service-level
guarantee, outside these vectors.

## Not in this proposal

Wire formats for share management, invites to people and families, guardian consent capture,
billing tiers, the myself.md HTTP routes, and the ingest artifact kinds for Whereday and
screentime.md (their records reuse this record model, with location and screen-time sources). Those belong in the myself.md backend and get their own contract once
built. The authorization rules they enforce are the ones above.
